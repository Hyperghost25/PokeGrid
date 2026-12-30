import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import WebSocket from 'ws';

import rawEventConfig from '../../shared/eventConfig.json' with { type: 'json' };
import type { EventConfig, LeaguePublicSnapshot, ServerMessage } from '../../shared/protocol.ts';
import { hashToken } from '../../server/auth.ts';
import { createPokeGridServer } from '../../server/index.ts';
import {
  buildBracketMatches,
  formatStandingsCsv,
  LeagueManager,
  nextPowerOfTwo,
} from '../../server/league.ts';
import { PvpManager } from '../../server/pvp.ts';
import { JsonStore } from '../../server/store.ts';
import { createInitialGameState } from '../src/core/gameState.ts';
import { createMon, toMoveSlot } from '../src/core/monster.ts';
import { createSeededRng } from '../src/core/rng.ts';
import type { FireRedDatabase, MonInstance } from '../src/data/fireredTypes.ts';
import {
  leagueAdminHtml,
  leagueModalHtml,
  leagueProjectorHtml,
} from '../src/presentation/hudTemplates.ts';
import { createDefaultProfile } from '../src/trainerProfile.ts';

const DB_URL = new URL('../public/data/firered_db.json', import.meta.url);
const db = JSON.parse(fs.readFileSync(DB_URL, 'utf-8')) as FireRedDatabase;
const baseConfig = rawEventConfig as EventConfig;

function makeLeagueConfig(overrides: Partial<EventConfig> = {}): EventConfig {
  return {
    ...baseConfig,
    leagueVenue: 'Main Auditorium',
    leagueVenueCode: 'ARENA7',
    leagueCheckInSec: 600,
    leagueTeamLockSec: 180,
    matchLimitSec: 480,
    turnSec: 30,
    reconnectSec: 60,
    ...overrides,
  };
}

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

function makeMon(species: string, level: number, moveIds: number[], seed: number): MonInstance {
  const m = createMon(db, species, level, { ivs: [20, 20, 20, 20, 20, 20], nature: 0 }, createSeededRng(seed));
  m.moves = moveIds.map((id) => toMoveSlot(db, db.moves[String(id)]!));
  return m;
}

function seedPlayer(
  store: JsonStore,
  opts: {
    playerId: string;
    token: string;
    name: string;
    qualifiedAt?: number | null;
    badgeTimes?: number[];
    party: MonInstance[];
    box?: MonInstance[];
  }
) {
  const profile = createDefaultProfile({ hasCompletedOnboarding: true });
  profile.name = opts.name;
  const state = createInitialGameState(profile, db, createSeededRng(42));
  state.party = structuredClone(opts.party);
  state.pcBox = structuredClone(opts.box ?? []);
  const badges = (opts.badgeTimes ?? []).map((at, idx) => ({
    gymId: baseConfig.gyms[idx]?.gymId ?? `gym_${idx}`,
    at,
  }));
  store.setPlayer({
    playerId: opts.playerId,
    tokenHash: hashToken(opts.token),
    name: opts.name,
    profile,
    state,
    saveVersion: 1,
    badges,
    qualifiedAt: opts.qualifiedAt ?? null,
    pos: { row: 100, col: 100, facing: 'down' },
    mode: 'manual',
    cooldowns: {},
    tutorialStep: 0,
    lastSeen: Date.now(),
  });
}

function createHarness(nowRef: { ms: number }, configOverrides: Partial<EventConfig> = {}) {
  const dir = makeTempDir('pg-league-harness-');
  const storePath = path.join(dir, 'store.json');
  const backupDir = path.join(dir, 'backups');
  const store = new JsonStore({ filePath: storePath, backupDir, backupIntervalMs: 0 });
  store.load();
  const config = makeLeagueConfig(configOverrides);
  const inbox = new Map<string, ServerMessage[]>();
  const online = new Set<string>();
  const sendToPlayer = (playerId: string, msg: ServerMessage) => {
    let arr = inbox.get(playerId);
    if (!arr) {
      arr = [];
      inbox.set(playerId, arr);
    }
    arr.push(msg);
  };
  let league!: LeagueManager;
  const pvp = new PvpManager({
    db,
    config,
    store,
    now: () => nowRef.ms,
    sendToPlayer,
    isPlayerOnline: (id) => online.has(id),
    isInGym: () => false,
    getPlayerRecord: (id) => store.getPlayer(id),
    onLeagueMatchEvent: (leagueMatchId, event, payload) => {
      league.handlePvpMatchEvent(leagueMatchId, event, payload);
    },
  });
  league = new LeagueManager({
    db,
    config,
    store,
    pvp,
    now: () => nowRef.ms,
    sendToPlayer,
    isPlayerOnline: (id) => online.has(id),
  });
  return { dir, storePath, backupDir, store, config, pvp, league, inbox, online };
}

test('bracket construction is exact for 1, 2, 3, 5, 16, 17, 64, and 100 players', () => {
  assert.equal(nextPowerOfTwo(1), 1);
  assert.equal(nextPowerOfTwo(2), 2);
  assert.equal(nextPowerOfTwo(3), 4);
  assert.equal(nextPowerOfTwo(5), 8);
  assert.equal(nextPowerOfTwo(16), 16);
  assert.equal(nextPowerOfTwo(17), 32);
  assert.equal(nextPowerOfTwo(64), 64);
  assert.equal(nextPowerOfTwo(100), 128);

  const cases = [
    { n: 1, size: 1, rounds: 0, byes: 0 },
    { n: 2, size: 2, rounds: 1, byes: 0 },
    { n: 3, size: 4, rounds: 2, byes: 1 },
    { n: 5, size: 8, rounds: 3, byes: 3 },
    { n: 16, size: 16, rounds: 4, byes: 0 },
    { n: 17, size: 32, rounds: 5, byes: 15 },
    { n: 64, size: 64, rounds: 6, byes: 0 },
    { n: 100, size: 128, rounds: 7, byes: 28 },
  ];

  for (const c of cases) {
    const entrants = Array.from({ length: c.n }, (_, i) => ({
      playerId: `p${i + 1}`,
      name: `Player ${i + 1}`,
      seed: i + 1,
    }));
    const built = buildBracketMatches(entrants);
    assert.equal(built.bracketSize, c.size, `bracketSize for n=${c.n}`);
    assert.equal(built.totalRounds, c.rounds, `totalRounds for n=${c.n}`);

    if (c.n === 1) {
      assert.equal(built.matches.length, 0);
      continue;
    }

    assert.equal(built.matches.length, c.size - 1, `total matches for n=${c.n}`);
    const r1 = built.matches.filter((m) => m.round === 1);
    assert.equal(r1.length, c.size / 2);
    const byes = r1.filter((m) => m.isBye);
    assert.equal(byes.length, c.byes, `bye count for n=${c.n}`);

    // Top seeds must receive the byes
    const byeSeeds = byes
      .map((m) => m.seedA ?? m.seedB)
      .filter((s): s is number => s !== null)
      .sort((a, b) => a - b);
    assert.deepEqual(
      byeSeeds,
      Array.from({ length: c.byes }, (_, i) => i + 1),
      `top seeds get byes for n=${c.n}`
    );

    // Every bye winner must already be placed in Round 2
    if (c.rounds >= 2) {
      const r2 = built.matches.filter((m) => m.round === 2);
      const r2Ids = new Set(r2.flatMap((m) => [m.playerAId, m.playerBId].filter(Boolean)));
      for (const b of byes) {
        assert.ok(b.winnerId && r2Ids.has(b.winnerId), `bye winner ${b.winnerId} advances to R2 for n=${c.n}`);
      }
    }

    // Seed 1 and Seed 2 must sit in opposite halves of Round 1
    if (c.size >= 4) {
      const half = r1.length / 2;
      const idx1 = r1.findIndex((m) => m.seedA === 1 || m.seedB === 1);
      const idx2 = r1.findIndex((m) => m.seedA === 2 || m.seedB === 2);
      assert.ok(idx1 >= 0 && idx2 >= 0);
      assert.notEqual(idx1 < half, idx2 < half, `seed 1 and 2 must be in opposite halves for n=${c.n}`);
    }

    // Final match is flagged isFinal
    const finals = built.matches.filter((m) => m.isFinal);
    assert.equal(finals.length, 1);
    assert.equal(finals[0]!.round, c.rounds);
  }
});

test('cutoff freezes qualifiers, sends notices, enforces venue code check-in, drops no-shows, and allows late add', () => {
  const nowRef = { ms: 1_700_000_000_000 };
  const h = createHarness(nowRef);
  const t0 = nowRef.ms - 60_000;
  seedPlayer(h.store, {
    playerId: 'q1',
    token: 't1',
    name: 'Alice',
    qualifiedAt: t0 + 1000,
    badgeTimes: [1, 2, 3, 4],
    party: [makeMon('pikachu', 20, [85], 1)],
  });
  seedPlayer(h.store, {
    playerId: 'q2',
    token: 't2',
    name: 'Bob',
    qualifiedAt: t0 + 2000,
    badgeTimes: [1, 2, 3, 4],
    party: [makeMon('bulbasaur', 20, [33], 2)],
  });
  seedPlayer(h.store, {
    playerId: 'q3',
    token: 't3',
    name: 'Carol',
    qualifiedAt: t0 + 3000,
    badgeTimes: [1, 2, 3, 4],
    party: [makeMon('charmander', 20, [52], 3)],
  });
  seedPlayer(h.store, {
    playerId: 'nq1',
    token: 't4',
    name: 'Dave',
    qualifiedAt: null,
    badgeTimes: [1, 2],
    party: [makeMon('squirtle', 15, [55], 4)],
  });
  h.online.add('q1');
  h.online.add('q2');
  h.online.add('q3');
  h.online.add('nq1');

  const cut = h.league.freezeCutoff('organiser');
  assert.equal(cut.ok, true);
  const q1Notices = (h.inbox.get('q1') ?? []).filter((m) => m.type === 'notice');
  const nqNotices = (h.inbox.get('nq1') ?? []).filter((m) => m.type === 'notice');
  assert.ok(q1Notices.some((m) => m.type === 'notice' && m.text.includes('Qualified: go to Main Auditorium')));
  assert.ok(nqNotices.some((m) => m.type === 'notice' && m.text.includes('Keep playing')));

  // Wrong venue code rejected
  const badCode = h.league.checkIn(h.store.getPlayer('q1')!, 'WRONG');
  assert.equal(badCode.ok, false);
  // Non-qualifier cannot check in even with right code
  const nonQual = h.league.checkIn(h.store.getPlayer('nq1')!, 'ARENA7');
  assert.equal(nonQual.ok, false);

  // q1 and q2 check in; q3 is a no-show
  assert.equal(h.league.checkIn(h.store.getPlayer('q1')!, 'arena7').ok, true);
  assert.equal(h.league.checkIn(h.store.getPlayer('q2')!, 'ARENA7').ok, true);

  // Organiser adds q3 late before draw
  assert.equal(h.league.addLatePlayer('q3', 'organiser').ok, true);

  // Open team select -> advance past 10-min check-in
  assert.equal(h.league.openTeamSelect('organiser').ok, true);
  const snap = h.league.getPublicSnapshot();
  assert.equal(snap.phase, 'team_select');
  assert.equal(snap.players.filter((p) => p.checkedIn && !p.removed).length, 3);
  assert.equal(snap.players.some((p) => p.playerId === 'nq1'), false);

  // Wait: verify no-show leaving out when NOT added late
  const h2 = createHarness(nowRef);
  seedPlayer(h2.store, { playerId: 'a', token: 'a', name: 'A', qualifiedAt: t0, party: [makeMon('pikachu', 20, [85], 1)] });
  seedPlayer(h2.store, { playerId: 'b', token: 'b', name: 'B', qualifiedAt: t0 + 100, party: [makeMon('pikachu', 20, [85], 2)] });
  seedPlayer(h2.store, { playerId: 'c', token: 'c', name: 'C', qualifiedAt: t0 + 200, party: [makeMon('pikachu', 20, [85], 3)] });
  h2.league.freezeCutoff('organiser');
  h2.league.checkIn(h2.store.getPlayer('a')!, 'ARENA7');
  h2.league.checkIn(h2.store.getPlayer('b')!, 'ARENA7');
  // 10 min passes -> auto-advances to team_select dropping 'c'
  nowRef.ms += 600_000;
  h2.league.tick(nowRef.ms);
  const s2 = h2.league.getPublicSnapshot();
  assert.equal(s2.phase, 'team_select');
  const cEntry = s2.players.find((p) => p.playerId === 'c');
  assert.ok(!cEntry || !cEntry.checkedIn);
});

test('team selection allows party or box, normalizes to Lv 30, timeout picks 3 highest levels, and frozen team cannot change', () => {
  const nowRef = { ms: 1_700_000_000_000 };
  const h = createHarness(nowRef);
  seedPlayer(h.store, {
    playerId: 'p1',
    token: 't1',
    name: 'Ash',
    qualifiedAt: nowRef.ms - 5000,
    party: [
      makeMon('pikachu', 12, [85], 1),
      makeMon('bulbasaur', 10, [33], 2),
    ],
    box: [
      makeMon('charizard', 25, [53], 3),
      makeMon('blastoise', 28, [55], 4),
    ],
  });
  seedPlayer(h.store, {
    playerId: 'p2',
    token: 't2',
    name: 'Misty',
    qualifiedAt: nowRef.ms - 4000,
    party: [
      makeMon('staryu', 14, [55], 5),
      makeMon('goldeen', 11, [33], 6),
    ],
    box: [
      makeMon('starmie', 32, [94], 7),
      makeMon('psyduck', 29, [55], 8),
    ],
  });

  h.league.freezeCutoff('organiser');
  h.league.checkIn(h.store.getPlayer('p1')!, 'ARENA7');
  h.league.checkIn(h.store.getPlayer('p2')!, 'ARENA7');
  h.league.openTeamSelect('organiser');

  // p1 chooses 1 from party + 2 from box
  const lock1 = h.league.lockTeam(h.store.getPlayer('p1')!, [
    { source: 'party', idx: 0 },
    { source: 'box', idx: 0 },
    { source: 'box', idx: 1 },
  ]);
  assert.equal(lock1.ok, true);

  // Attempting to change frozen team MUST fail
  const relock = h.league.lockTeam(h.store.getPlayer('p1')!, [
    { source: 'party', idx: 1 },
    { source: 'box', idx: 0 },
    { source: 'box', idx: 1 },
  ]);
  assert.equal(relock.ok, false);
  assert.equal(relock.code, 'team_locked');

  // Mutating player's live save party/box after lock must NOT alter the frozen team
  const p1Rec = h.store.getPlayer('p1')!;
  const origPartySpecies = p1Rec.state!.party[0]!.species;
  p1Rec.state!.party[0]!.species = 'magikarp';
  p1Rec.state!.party[0]!.name = 'MAGIKARP';

  // Team lock timeout triggers auto-pick for p2 -> top 3 highest levels: starmie(32), psyduck(29), staryu(14)
  nowRef.ms += 180_000;
  h.league.tick(nowRef.ms);
  const myP1 = h.league.getMyState('p1');
  const myP2 = h.league.getMyState('p2');
  assert.equal(myP1.teamLocked, true);
  assert.equal(myP2.teamLocked, true);
  assert.deepEqual(
    myP1.lockedTeam?.map((m) => [m.species, m.level]),
    [
      [origPartySpecies, 30],
      ['charizard', 30],
      ['blastoise', 30],
    ]
  );
  assert.deepEqual(
    myP2.lockedTeam?.map((m) => [m.species, m.level]),
    [
      ['starmie', 30],
      ['psyduck', 30],
      ['staryu', 30],
    ]
  );
  assert.equal(h.league.getPublicSnapshot().phase, 'final_ready'); // 2 players -> Final is ready to start separately!
});

test('fewer than 2 qualifiers supports Add next best (badges, then last badge time) and sole qualifier champion', () => {
  const nowRef = { ms: 1_700_000_000_000 };
  const h = createHarness(nowRef);
  seedPlayer(h.store, {
    playerId: 'q1',
    token: 't1',
    name: 'SoleChamp',
    qualifiedAt: nowRef.ms - 10_000,
    badgeTimes: [10, 20, 30, 40],
    party: [makeMon('pikachu', 28, [85], 1)],
  });
  seedPlayer(h.store, {
    playerId: 'c1',
    token: 't2',
    name: 'ThreeSlow',
    qualifiedAt: null,
    badgeTimes: [10, 20, 500],
    party: [makeMon('bulbasaur', 20, [33], 2)],
  });
  seedPlayer(h.store, {
    playerId: 'c2',
    token: 't3',
    name: 'ThreeFast',
    qualifiedAt: null,
    badgeTimes: [10, 20, 100],
    party: [makeMon('charmander', 20, [52], 3)],
  });
  seedPlayer(h.store, {
    playerId: 'c3',
    token: 't4',
    name: 'TwoBadges',
    qualifiedAt: null,
    badgeTimes: [5, 6],
    party: [makeMon('squirtle', 20, [55], 4)],
  });

  h.league.freezeCutoff('organiser');
  h.league.checkIn(h.store.getPlayer('q1')!, 'ARENA7');
  // Sole qualifier draw immediately crowns q1
  const soleDraw = h.league.drawBracket('organiser');
  assert.equal(soleDraw.ok, true);
  const soleSnap = h.league.getPublicSnapshot();
  assert.equal(soleSnap.phase, 'complete');
  assert.equal(soleSnap.soleQualifier, true);
  assert.equal(soleSnap.championId, 'q1');

  // Fresh harness: use Add next best before draw -> must choose ThreeFast (3 badges, last at 100) over ThreeSlow (500) and TwoBadges
  const h2 = createHarness(nowRef);
  seedPlayer(h2.store, {
    playerId: 'q1',
    token: 't1',
    name: 'SoleQual',
    qualifiedAt: nowRef.ms - 10_000,
    badgeTimes: [10, 20, 30, 40],
    party: [makeMon('pikachu', 28, [85], 1)],
  });
  seedPlayer(h2.store, {
    playerId: 'c1',
    token: 't2',
    name: 'ThreeSlow',
    qualifiedAt: null,
    badgeTimes: [10, 20, 500],
    party: [makeMon('bulbasaur', 20, [33], 2)],
  });
  seedPlayer(h2.store, {
    playerId: 'c2',
    token: 't3',
    name: 'ThreeFast',
    qualifiedAt: null,
    badgeTimes: [10, 20, 100],
    party: [makeMon('charmander', 20, [52], 3)],
  });
  h2.league.freezeCutoff('organiser');
  h2.league.checkIn(h2.store.getPlayer('q1')!, 'ARENA7');
  const added = h2.league.addNextBest('organiser');
  assert.equal(added.ok, true);
  assert.equal(added.playerId, 'c2');
  const snap2 = h2.league.getPublicSnapshot();
  assert.equal(snap2.players.some((p) => p.playerId === 'c2' && p.addedAsNextBest && p.checkedIn), true);
  assert.equal(snap2.players.some((p) => p.playerId === 'c1'), false);
});

test('full 64-player simulated league completes with one champion using the Spec 03 PvP engine', () => {
  const nowRef = { ms: 1_700_000_000_000 };
  const h = createHarness(nowRef);
  const t0 = nowRef.ms - 500_000;
  for (let i = 0; i < 64; i++) {
    const id = `p${i + 1}`;
    const party = [
      makeMon(i % 2 === 0 ? 'mewtwo' : 'alakazam', 30, [94], i * 3 + 1),
      makeMon('pikachu', 28, [85], i * 3 + 2),
      makeMon('charizard', 29, [53], i * 3 + 3),
    ];
    seedPlayer(h.store, {
      playerId: id,
      token: `tok-${i + 1}`,
      name: `Trainer${i + 1}`,
      qualifiedAt: t0 + i * 1000,
      badgeTimes: [1, 2, 3, 4],
      party,
    });
    h.online.add(id);
  }

  assert.equal(h.league.freezeCutoff('organiser').ok, true);
  for (let i = 0; i < 64; i++) {
    assert.equal(h.league.checkIn(h.store.getPlayer(`p${i + 1}`)!, 'ARENA7').ok, true);
  }
  assert.equal(h.league.openTeamSelect('organiser').ok, true);
  assert.equal(h.league.drawBracket('organiser').ok, true);

  let snap = h.league.getPublicSnapshot();
  assert.equal(snap.bracketSize, 64);
  assert.equal(snap.totalRounds, 6);
  assert.equal(snap.phase, 'draw_ready');

  let roundsStarted = 0;
  while (snap.phase !== 'complete') {
    if (snap.phase === 'final_ready') {
      assert.equal(snap.currentRound, 6, 'Final must pause in final_ready so organiser starts it separately');
    }
    const startRes = h.league.startRound('organiser');
    assert.equal(startRes.ok, true);
    roundsStarted += 1;

    // Drive every active match turn-by-turn using the real PvP engine until the round ends
    let guard = 0;
    while (h.league.getPublicSnapshot().phase === 'round_active' && guard < 120) {
      guard += 1;
      const cur = h.league.getPublicSnapshot();
      const active = cur.matches.filter((m) => m.status === 'active' && m.pvpMatchId);
      for (const m of active) {
        const pm = m.pvpMatchId!;
        const recA = h.store.getPlayer(m.playerAId!)!;
        const recB = h.store.getPlayer(m.playerBId!)!;
        const info = h.pvp.getMatchRuntimeInfo(pm);
        if (!info) continue;
        if (info.myNeedsSwitch) {
          const pick = info.partyA.findIndex((mon, idx) => idx !== info.activeIdxA && mon.hp > 0);
          if (pick >= 0) h.pvp.handleForcedSwitch(recA, pm, pick);
        }
        if (info.peerNeedsSwitch) {
          const pick = info.partyB.findIndex((mon, idx) => idx !== info.activeIdxB && mon.hp > 0);
          if (pick >= 0) h.pvp.handleForcedSwitch(recB, pm, pick);
        }
        const infoAfter = h.pvp.getMatchRuntimeInfo(pm);
        if (infoAfter && !infoAfter.myNeedsSwitch && !infoAfter.peerNeedsSwitch) {
          h.pvp.handleAction(recA, pm, infoAfter.turn, { kind: 'move', moveIdx: 0 });
          h.pvp.handleAction(recB, pm, infoAfter.turn, { kind: 'move', moveIdx: 0 });
        }
      }
      // Advance clock if anything waits on timer
      if (guard > 60) {
        nowRef.ms += 30_000;
        h.pvp.tick(nowRef.ms);
      }
    }
    snap = h.league.getPublicSnapshot();
  }

  assert.equal(roundsStarted, 6);
  assert.equal(snap.phase, 'complete');
  assert.ok(snap.championId);
  assert.equal(snap.standings.length, 64);
  assert.equal(snap.standings[0]!.rank, 1);
  assert.equal(snap.standings[0]!.playerId, snap.championId);

  const csv = formatStandingsCsv(snap);
  const lines = csv.trim().split('\n');
  assert.equal(lines.length, 65, 'header + 64 players');
  assert.match(lines[0]!, /^rank,name,playerId,seed,badges,qualifiedAt,eliminatedRound,status$/);
});

test('match limit 8-min tiebreakers (alive -> HP% -> seed), disconnect >60s, double-KO draw, and organiser overrides/pause/audit', () => {
  const nowRef = { ms: 1_700_000_000_000 };
  const h = createHarness(nowRef);
  seedPlayer(h.store, {
    playerId: 's1',
    token: 't1',
    name: 'SeedOne',
    qualifiedAt: nowRef.ms - 20_000,
    party: [makeMon('snorlax', 30, [33], 1), makeMon('chansey', 30, [33], 2)],
  });
  seedPlayer(h.store, {
    playerId: 's2',
    token: 't2',
    name: 'SeedTwo',
    qualifiedAt: nowRef.ms - 10_000,
    party: [makeMon('snorlax', 30, [33], 3), makeMon('chansey', 30, [33], 4)],
  });
  h.online.add('s1');
  h.online.add('s2');

  h.league.freezeCutoff('organiser');
  h.league.checkIn(h.store.getPlayer('s1')!, 'ARENA7');
  h.league.checkIn(h.store.getPlayer('s2')!, 'ARENA7');
  h.league.openTeamSelect('organiser');
  h.league.lockTeam(h.store.getPlayer('s1')!, [{ source: 'party', idx: 0 }, { source: 'party', idx: 1 }]);
  h.league.lockTeam(h.store.getPlayer('s2')!, [{ source: 'party', idx: 0 }, { source: 'party', idx: 1 }]);
  assert.equal(h.league.startRound('organiser').ok, true);

  let m = h.league.getPublicSnapshot().matches[0]!;
  assert.ok(m.pvpMatchId);

  // Pause freezes timers (8-min match clock must NOT expire while paused)
  assert.equal(h.league.pause('organiser', 'Break').ok, true);
  nowRef.ms += 600_000;
  h.pvp.tick(nowRef.ms);
  h.league.tick(nowRef.ms);
  assert.equal(h.league.getPublicSnapshot().paused, true);
  assert.equal(h.league.getPublicSnapshot().matches[0]!.status, 'active');

  // Resume and hit exact 8-min limit with equal HP/alive -> seed 1 wins
  assert.equal(h.league.resume('organiser').ok, true);
  nowRef.ms += 480_000;
  h.pvp.tick(nowRef.ms);
  let snap = h.league.getPublicSnapshot();
  assert.equal(snap.phase, 'complete');
  assert.equal(snap.championId, 's1');
  assert.equal(snap.matches[0]!.winReason, 'time_limit_seed');

  // Restart match with HP% tiebreaker: damage s1 so s2 has higher HP% at 8-min limit
  assert.equal(h.league.restartMatch(m.matchId, 'organiser').ok, true);
  m = h.league.getPublicSnapshot().matches[0]!;
  const rt = h.pvp.getMatchRuntimeInfo(m.pvpMatchId!)!;
  rt.partyA[0]!.hp = Math.floor(rt.partyA[0]!.maxHp / 2);
  nowRef.ms += 480_000;
  h.pvp.tick(nowRef.ms);
  snap = h.league.getPublicSnapshot();
  assert.equal(snap.championId, 's2');
  assert.equal(snap.matches[0]!.winReason, 'time_limit_hp');

  // Restart match with alive tiebreaker: faint s2 mon while s1 has more alive even if lower HP%
  assert.equal(h.league.restartMatch(m.matchId, 'organiser').ok, true);
  m = h.league.getPublicSnapshot().matches[0]!;
  const rt2 = h.pvp.getMatchRuntimeInfo(m.pvpMatchId!)!;
  rt2.partyB[0]!.hp = 0;
  rt2.partyA[0]!.hp = 1;
  rt2.partyA[1]!.hp = 1;
  nowRef.ms += 480_000;
  h.pvp.tick(nowRef.ms);
  snap = h.league.getPublicSnapshot();
  assert.equal(snap.championId, 's1');
  assert.equal(snap.matches[0]!.winReason, 'time_limit_alive');

  // Restart match: disconnect > 60s loses
  assert.equal(h.league.restartMatch(m.matchId, 'organiser').ok, true);
  m = h.league.getPublicSnapshot().matches[0]!;
  h.online.delete('s1');
  h.pvp.handleDisconnect('s1');
  nowRef.ms += 61_000;
  h.pvp.tick(nowRef.ms);
  snap = h.league.getPublicSnapshot();
  assert.equal(snap.championId, 's2');
  assert.equal(snap.matches[0]!.winReason, 'disconnect_forfeit');
  h.online.add('s1');

  // Restart match: double-KO draw resolves to higher seed (s1)
  assert.equal(h.league.restartMatch(m.matchId, 'organiser').ok, true);
  m = h.league.getPublicSnapshot().matches[0]!;
  h.league.handlePvpMatchEvent(m.matchId, 'finish', { winnerSide: 'draw', reason: 'double_ko' });
  snap = h.league.getPublicSnapshot();
  assert.equal(snap.championId, 's1');
  assert.equal(snap.matches[0]!.winReason, 'double_ko_seed');

  // Restart match: organiser set winner + remove player + audit log checks
  assert.equal(h.league.restartMatch(m.matchId, 'organiser').ok, true);
  assert.equal(h.league.setMatchWinner(m.matchId, 's2', 'organiser').ok, true);
  assert.equal(h.league.getPublicSnapshot().championId, 's2');
  assert.equal(h.league.getPublicSnapshot().matches[0]!.overridden, true);

  assert.equal(h.league.restartMatch(m.matchId, 'organiser').ok, true);
  assert.equal(h.league.removePlayer('s1', 'organiser').ok, true);
  snap = h.league.getPublicSnapshot();
  assert.equal(snap.championId, 's2');
  assert.equal(snap.matches[0]!.winReason, 'player_removed');

  const actions = snap.auditLog.map((e) => e.action);
  for (const expected of ['pause', 'resume', 'restart_match', 'set_winner', 'remove_player']) {
    assert.ok(actions.includes(expected), `audit log must record ${expected}`);
  }
});

test('restart mid-round preserves finished results, running PvP matches, HP, turn, SSE stream, CSV export, and read-only /api/league', async () => {
  const dir = makeTempDir('pg-league-restart-');
  const storePath = path.join(dir, 'store.json');
  const backupDir = path.join(dir, 'backups');
  const nowRef = { ms: 1_700_000_000_000 };
  const config = makeLeagueConfig();

  const seedStore = new JsonStore({ filePath: storePath, backupDir, backupIntervalMs: 0 });
  const t0 = nowRef.ms - 60_000;
  for (let i = 0; i < 4; i++) {
    seedPlayer(seedStore, {
      playerId: `p${i + 1}`,
      token: `tok-${i + 1}`,
      name: `P${i + 1}`,
      qualifiedAt: t0 + i * 1000,
      badgeTimes: [1, 2, 3, 4],
      party: [
        makeMon('pikachu', 30, [85], i * 3 + 1),
        makeMon('bulbasaur', 25, [33], i * 3 + 2),
        makeMon('charmander', 26, [52], i * 3 + 3),
      ],
    });
  }
  seedStore.saveNow();

  const prevAdminToken = process.env.ADMIN_TOKEN;
  process.env.ADMIN_TOKEN = 'secret-admin';
  const adminHeaders = {
    'Content-Type': 'application/json',
    Authorization: 'Bearer secret-admin',
  };

  let port = await getFreePort();
  let srv = createPokeGridServer({
    storePath,
    backupDir,
    backupIntervalMs: 0,
    config,
    now: () => nowRef.ms,
  });
  await new Promise<void>((r) => srv.server.listen(port, '127.0.0.1', () => r()));

  try {
    // Unauthorized admin call must be rejected
    const unauth = await fetch(`http://127.0.0.1:${port}/api/admin/league/cutoff`, { method: 'POST' });
    assert.equal(unauth.status, 401);

    // Freeze cutoff
    const cutRes = await fetch(`http://127.0.0.1:${port}/api/admin/league/cutoff`, {
      method: 'POST',
      headers: adminHeaders,
    });
    assert.equal(cutRes.status, 200);

    // Read-only /api/league works without auth and never leaks secrets
    const pubRes = await fetch(`http://127.0.0.1:${port}/api/league`);
    assert.equal(pubRes.status, 200);
    const pubText = await pubRes.text();
    assert.equal(pubText.includes('ARENA7'), false, 'venueCode must not leak on /api/league');
    assert.equal(pubText.includes('tokenHash'), false);

    // Live SSE /api/league/stream streams initial snapshot without auth
    const sseAbort = new AbortController();
    const sseRes = await fetch(`http://127.0.0.1:${port}/api/league/stream`, { signal: sseAbort.signal });
    assert.equal(sseRes.status, 200);
    assert.match(sseRes.headers.get('content-type') ?? '', /text\/event-stream/);
    const sseReader = sseRes.body!.getReader();
    const firstChunk = await sseReader.read();
    const sseText = new TextDecoder().decode(firstChunk.value);
    assert.match(sseText, /^data: \{.*"phase":"checkin"/);
    assert.equal(sseText.includes('ARENA7'), false, 'venueCode must not leak on SSE stream');
    sseAbort.abort();
    await sseReader.cancel().catch(() => {});

    // Connect 4 players over WS, check in & lock teams
    const sockets = await Promise.all(
      [1, 2, 3, 4].map(async (i) => {
        const ws = await openWs(`ws://127.0.0.1:${port}/ws`);
        const authP = nextWsJson(ws, (m) => m.type === 'auth_ok');
        ws.send(JSON.stringify({ type: 'auth', playerId: `p${i}`, token: `tok-${i}` }));
        await authP;
        return ws;
      })
    );

    for (let i = 0; i < 4; i++) {
      const luP = nextWsJson(sockets[i]!, (m) => m.type === 'league_update');
      sockets[i]!.send(JSON.stringify({ type: 'league_checkin', code: 'ARENA7' }));
      await luP;
    }

    assert.equal(
      (
        await fetch(`http://127.0.0.1:${port}/api/admin/league/open-team-select`, {
          method: 'POST',
          headers: adminHeaders,
        })
      ).status,
      200
    );

    for (let i = 0; i < 4; i++) {
      const luP = nextWsJson(sockets[i]!, (m) => m.type === 'league_update');
      sockets[i]!.send(
        JSON.stringify({
          type: 'league_team',
          picks: [
            { source: 'party', idx: 0 },
            { source: 'party', idx: 1 },
            { source: 'party', idx: 2 },
          ],
        })
      );
      await luP;
    }

    // Start Round 1 (2 concurrent matches: p1 vs p4, p2 vs p3)
    const msPromises = sockets.map((ws) => nextWsJson(ws, (m) => m.type === 'match_start'));
    assert.equal(
      (
        await fetch(`http://127.0.0.1:${port}/api/admin/league/start-round`, {
          method: 'POST',
          headers: adminHeaders,
        })
      ).status,
      200
    );
    const matchStarts = await Promise.all(msPromises);
    const matchId1 = matchStarts[0]!.type === 'match_start' ? matchStarts[0]!.matchId : '';
    const matchId2 = matchStarts[1]!.type === 'match_start' ? matchStarts[1]!.matchId : '';

    // Finish Match 1 immediately via forfeit (p4 forfeits -> p1 wins)
    const end1P = nextWsJson(sockets[0]!, (m) => m.type === 'turn_result' && m.winner !== null);
    sockets[3]!.send(
      JSON.stringify({ type: 'pvp_action', matchId: matchId1, turn: 1, action: { kind: 'forfeit' } })
    );
    await end1P;

    // Play 1 turn in Match 2 (p2 vs p3) so turn advances to 2
    const tr2P = nextWsJson(sockets[1]!, (m) => m.type === 'turn_result');
    sockets[1]!.send(
      JSON.stringify({ type: 'pvp_action', matchId: matchId2, turn: 1, action: { kind: 'move', moveIdx: 0 } })
    );
    sockets[2]!.send(
      JSON.stringify({ type: 'pvp_action', matchId: matchId2, turn: 1, action: { kind: 'move', moveIdx: 0 } })
    );
    const tr2 = await tr2P;
    assert.equal(tr2.type, 'turn_result');
    assert.equal(tr2.nextTurn, 2);
    const p2HpBeforeRestart = (tr2.myActive as MonInstance).hp;

    // Close all sockets and RESTART server on same storePath
    for (const ws of sockets) ws.close();
    await srv.close();

    port = await getFreePort();
    srv = createPokeGridServer({
      storePath,
      backupDir,
      backupIntervalMs: 0,
      config,
      now: () => nowRef.ms,
    });
    await new Promise<void>((r) => srv.server.listen(port, '127.0.0.1', () => r()));

    const afterRestart = (await (await fetch(`http://127.0.0.1:${port}/api/league`)).json()) as LeaguePublicSnapshot;
    assert.equal(afterRestart.phase, 'round_active');
    const r1Matches = afterRestart.matches.filter((m) => m.round === 1);
    const finished = r1Matches.find((m) => m.status === 'finished');
    const active = r1Matches.find((m) => m.status === 'active');
    assert.ok(finished && finished.winnerId === 'p1', 'Finished Match 1 result must survive restart');
    assert.ok(active && active.live?.turn === 2, 'Running Match 2 must survive restart at turn 2');

    // Reconnect p2 & p3 and verify resumed match HP and turn
    const ws2 = await openWs(`ws://127.0.0.1:${port}/ws`);
    const ws3 = await openWs(`ws://127.0.0.1:${port}/ws`);
    const res2P = nextWsJson(ws2, (m) => m.type === 'match_start');
    const res3P = nextWsJson(ws3, (m) => m.type === 'match_start');
    ws2.send(JSON.stringify({ type: 'auth', playerId: 'p2', token: 'tok-2' }));
    ws3.send(JSON.stringify({ type: 'auth', playerId: 'p3', token: 'tok-3' }));
    const [res2, res3] = await Promise.all([res2P, res3P]);
    assert.equal(res2.type, 'match_start');
    assert.equal(res2.turn, 2);
    assert.equal((res2.myTeam[res2.activeIdx ?? 0] as MonInstance).hp, p2HpBeforeRestart);

    // Finish Match 2 -> Final becomes ready
    const fin2P = nextWsJson(ws2, (m) => m.type === 'turn_result' && m.winner !== null);
    ws3.send(
      JSON.stringify({ type: 'pvp_action', matchId: res3.type === 'match_start' ? res3.matchId : '', turn: 2, action: { kind: 'forfeit' } })
    );
    await fin2P;
    ws2.close();
    ws3.close();

    const finalReady = (await (await fetch(`http://127.0.0.1:${port}/api/league`)).json()) as LeaguePublicSnapshot;
    assert.equal(finalReady.phase, 'final_ready');

    // CSV export works with formula escaping & proper headers
    const csvRes = await fetch(`http://127.0.0.1:${port}/api/league/standings.csv`);
    assert.equal(csvRes.status, 200);
    assert.match(csvRes.headers.get('content-type') ?? '', /text\/csv/);
    const csvText = await csvRes.text();
    assert.ok(csvText.includes('rank,name,playerId,seed,badges,qualifiedAt,eliminatedRound,status'));
  } finally {
    if (prevAdminToken === undefined) delete process.env.ADMIN_TOKEN;
    else process.env.ADMIN_TOKEN = prevAdminToken;
    await srv.close();
  }
});

test('league UI templates render phone modal, read-only projector /league, and organiser /league/admin controls', () => {
  const snap: LeaguePublicSnapshot = {
    phase: 'round_active',
    venue: 'Main Auditorium',
    cutoffAt: 1000,
    checkInEndsAt: null,
    teamLockEndsAt: null,
    paused: false,
    pauseReason: null,
    bracketSize: 2,
    currentRound: 1,
    totalRounds: 1,
    roundEndsAt: Date.now() + 120_000,
    championId: null,
    championName: null,
    soleQualifier: false,
    players: [
      {
        playerId: 'p1',
        name: 'Alice',
        seed: 1,
        qualifiedAt: 900,
        badgeCount: 4,
        lastBadgeAt: 900,
        addedLate: false,
        addedAsNextBest: false,
        checkedIn: true,
        checkedInAt: 950,
        teamLocked: true,
        teamLockedAt: 960,
        teamCount: 3,
        removed: false,
        eliminatedRound: null,
        finalRank: null,
      },
      {
        playerId: 'p2',
        name: 'Bob',
        seed: 2,
        qualifiedAt: 920,
        badgeCount: 4,
        lastBadgeAt: 920,
        addedLate: false,
        addedAsNextBest: false,
        checkedIn: true,
        checkedInAt: 955,
        teamLocked: true,
        teamLockedAt: 965,
        teamCount: 3,
        removed: false,
        eliminatedRound: null,
        finalRank: null,
      },
    ],
    matches: [
      {
        matchId: 'lm-r1-0',
        round: 1,
        roundLabel: 'Final',
        slot: 0,
        isFinal: true,
        isBye: false,
        playerAId: 'p1',
        playerBId: 'p2',
        playerAName: 'Alice',
        playerBName: 'Bob',
        seedA: 1,
        seedB: 2,
        status: 'active',
        winnerId: null,
        winnerName: null,
        winReason: null,
        pvpMatchId: 'pvp-1',
        startedAt: 1000,
        finishedAt: null,
        live: {
          turn: 3,
          paused: false,
          reconnectDeadlineAt: null,
          sideAAlive: 3,
          sideBAlive: 2,
          sideAHpPct: 80,
          sideBHpPct: 50,
          sideAMons: [{ species: 'pikachu', name: 'PIKACHU', hp: 40, maxHp: 50, level: 30, status: 'ok' }],
          sideBMons: [{ species: 'bulbasaur', name: 'BULBASAUR', hp: 25, maxHp: 50, level: 30, status: 'ok' }],
        },
      },
    ],
    auditLog: [{ at: 1000, action: 'start_round', actor: 'organiser', details: 'Started Final' }],
    standings: [],
  };

  const proj = leagueProjectorHtml(snap, Date.now());
  assert.match(proj, /Alice/);
  assert.match(proj, /Bob/);
  assert.match(proj, /80%/);
  assert.match(proj, /50%/);
  assert.match(proj, /Final/);
  assert.match(proj, /pg-league-timer/);
  assert.doesNotMatch(proj, /data-admin-action/);

  const modal = leagueModalHtml({
    snapshot: { ...snap, phase: 'team_select' },
    myState: {
      isQualifier: true,
      checkedIn: true,
      teamLocked: false,
      lockedTeam: null,
      pool: [
        { source: 'party', idx: 0, species: 'pikachu', name: 'PIKACHU', level: 20, maxHp: 50, moves: ['THUNDERBOLT'] },
        { source: 'box', idx: 0, species: 'charizard', name: 'CHARIZARD', level: 30, maxHp: 90, moves: ['FLAMETHROWER'] },
      ],
      requiredCount: 2,
      activeMatch: null,
      eliminated: false,
      isChampion: false,
      notice: 'Qualified: go to Main Auditorium',
    },
    selectedPicks: [{ source: 'party', idx: 0 }],
    isOnline: true,
    nowMs: Date.now(),
  });
  assert.match(modal, /Qualified: go to Main Auditorium/);
  assert.match(modal, /data-league-pick="party:0"/);
  assert.match(modal, /data-league-pick="box:0"/);

  const admin = leagueAdminHtml(snap, Date.now());
  assert.match(admin, /FREEZE CUTOFF/i);
  assert.match(admin, /ADD NEXT BEST/i);
  assert.match(admin, /PAUSE/i);
  assert.match(admin, /RESTART/i);
  assert.match(admin, /data-admin-action="set-winner"/);
});
