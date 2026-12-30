import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

import {
  computeCampusMapPoints,
  computeNextStep,
  formatActionableError,
  formatCutoffCountdown,
  formatGpsQuality,
  RESYNC_FLAG_KEY,
  triggerGameStuckReset,
} from '../src/core/playerHud.ts';
import { createDefaultBag, createDefaultBadges } from '../src/core/gameState.ts';
import { getNextGymAceLevel } from '../src/core/gyms.ts';
import {
  helpModalHtml,
  mapModalHtml,
  menuModalHtml,
} from '../src/presentation/hudTemplates.ts';
import { createPokeGridServer } from '../../server/index.ts';
import { AUTH_STORAGE_KEY } from '../src/net/mpClient.ts';
import { SAVE_STORAGE_KEY } from '../src/net/saveSync.ts';
import { GYM_PENDING_RESULTS_KEY } from '../src/core/gyms.ts';
import { createMemoryStorage } from '../src/storage/browserStorage.ts';
import type { BuildingSpec, WorldData } from '../src/types.ts';
import type { EventConfig } from '../../shared/protocol.ts';
import { db, mon } from './helpers.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');

const eventConfig = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'shared', 'eventConfig.json'), 'utf8')
) as EventConfig;

const sampleBuildings: BuildingSpec[] = [
  {
    id: 1,
    name: 'PokéCenter Rest Hall',
    kind: 'pokecenter',
    row0: 25,
    col0: 15,
    height: 5,
    width: 5,
    doorRow: 29,
    doorCol: 17,
    hasMailbox: false,
  },
  {
    id: 12,
    name: 'House Grey 5X4 012',
    kind: 'house_grey_5x4',
    row0: 103,
    col0: 76,
    height: 4,
    width: 5,
    doorRow: 106,
    doorCol: 78,
    hasMailbox: false,
  },
  {
    id: 84,
    name: 'House Grey 5X4 084',
    kind: 'house_grey_5x4',
    row0: 91,
    col0: 26,
    height: 4,
    width: 5,
    doorRow: 94,
    doorCol: 28,
    hasMailbox: false,
  },
  {
    id: 247,
    name: 'House Red 4X4 247',
    kind: 'house_red_4x4',
    row0: 60,
    col0: 100,
    height: 4,
    width: 4,
    doorRow: 63,
    doorCol: 102,
    hasMailbox: false,
  },
];

test('computeNextStep enforces exact Spec 11 priority order', () => {
  const gyms = eventConfig.gyms.slice(0, 3);
  const fullParty = [mon('charmander', 12), mon('pikachu', 10), mon('pidgey', 9)];
  const baseBadges = createDefaultBadges();

  // 1. All fainted -> heal (highest priority even with 0 balls and <3 mons)
  const fainted = [mon('charmander', 5, { hp: 0, status: 'fnt' })];
  const emptyBag = createDefaultBag();
  emptyBag.capsules.poke_ball = 0;
  emptyBag.capsules.great_ball = 0;
  emptyBag.capsules.ultra_ball = 0;
  emptyBag.capsules.master_ball = 1; // must be ignored!

  const stepHeal = computeNextStep({
    party: fainted,
    bag: emptyBag,
    badges: baseBadges,
    badgesRequired: 4,
    gyms,
    buildings: sampleBuildings,
    row: 100,
    col: 100,
    metersPerTile: 3,
    cameraYawRad: 0,
    cooldowns: {},
    nowMs: 1_000,
  });
  assert.equal(stepHeal.kind, 'heal');
  assert.match(stepHeal.text, /PokéCenter Rest Hall/);
  assert.match(stepHeal.text, /\d+m/);
  assert.equal(typeof stepHeal.angleDeg, 'number');

  // 2. Living team + 0 catch balls (ignoring master_ball) -> refill
  const stepRefill = computeNextStep({
    party: [mon('charmander', 5)],
    bag: emptyBag,
    badges: baseBadges,
    badgesRequired: 4,
    gyms,
    buildings: sampleBuildings,
    row: 100,
    col: 100,
    metersPerTile: 3,
    cameraYawRad: 0,
    cooldowns: {},
    nowMs: 1_000,
  });
  assert.equal(stepRefill.kind, 'refill');
  assert.match(stepRefill.text, /PokéCenter Rest Hall/);
  assert.match(stepRefill.text, /\d+m/);

  // 3. Balls available, team under 3 -> catch more
  const okBag = createDefaultBag();
  const stepCatch = computeNextStep({
    party: [mon('charmander', 8), mon('pidgey', 6)],
    bag: okBag,
    badges: baseBadges,
    badgesRequired: 4,
    gyms,
    buildings: sampleBuildings,
    row: 100,
    col: 100,
    metersPerTile: 3,
    cameraYawRad: 0,
    cooldowns: {},
    nowMs: 1_000,
  });
  assert.equal(stepCatch.kind, 'catch');
  assert.match(stepCatch.text, /2\/3/);

  // 4. Team of 3, top level below next gym's ace level (10 with 0 badges) -> train
  assert.equal(getNextGymAceLevel(0), 10);
  assert.equal(getNextGymAceLevel(1), 16);
  assert.equal(getNextGymAceLevel(2), 22);
  assert.equal(getNextGymAceLevel(3), 28);

  const lowTeam = [mon('charmander', 9), mon('pikachu', 8), mon('pidgey', 7)];
  const stepTrain = computeNextStep({
    party: lowTeam,
    bag: okBag,
    badges: baseBadges,
    badgesRequired: 4,
    gyms,
    buildings: sampleBuildings,
    row: 100,
    col: 100,
    metersPerTile: 3,
    cameraYawRad: 0,
    cooldowns: {},
    nowMs: 1_000,
  });
  assert.equal(stepTrain.kind, 'train');
  assert.match(stepTrain.text, /Lv\.10/);

  // 5. Ready for gym -> nearest unbeaten gym (name, metres, arrow)
  // Rock Gym (106, 78) is closest to (102, 85); cooldown pushes preference to Electric Gym (63, 102)
  const stepGym = computeNextStep({
    party: fullParty,
    bag: okBag,
    badges: baseBadges,
    badgesRequired: 4,
    gyms,
    buildings: sampleBuildings,
    row: 102,
    col: 85,
    metersPerTile: 3,
    cameraYawRad: 0,
    cooldowns: {},
    nowMs: 1_000,
  });
  assert.equal(stepGym.kind, 'gym');
  assert.equal(stepGym.gymId, 'rock');
  assert.match(stepGym.text, /Rock Gym/);
  assert.match(stepGym.text, /\d+m/);
  assert.equal(typeof stepGym.angleDeg, 'number');

  // If Rock Gym is beaten, next nearest unbeaten gym is Electric Gym (63, 102) vs Water (94, 28)
  const oneBadge = baseBadges.map((b) => (b.id === 'stone' ? { ...b, earned: true } : b));
  const stepAfterRock = computeNextStep({
    party: [mon('charmander', 16), mon('pikachu', 14), mon('pidgey', 12)],
    bag: okBag,
    badges: oneBadge,
    badgesRequired: 4,
    gyms,
    buildings: sampleBuildings,
    row: 102,
    col: 85,
    metersPerTile: 3,
    cameraYawRad: 0,
    cooldowns: {},
    nowMs: 1_000,
  });
  assert.equal(stepAfterRock.kind, 'gym');
  assert.equal(stepAfterRock.gymId, 'electric');

  // 6. Qualified (4 badges) -> wait for league
  const fourIds = new Set(['stone', 'tide', 'spark', 'leaf']);
  const fourBadges = baseBadges.map((b) => (fourIds.has(b.id) ? { ...b, earned: true } : b));
  const stepLeague = computeNextStep({
    party: fullParty,
    bag: okBag,
    badges: fourBadges,
    badgesRequired: 4,
    gyms,
    buildings: sampleBuildings,
    row: 102,
    col: 85,
    metersPerTile: 3,
    cameraYawRad: 0,
    cooldowns: {},
    nowMs: 1_000,
  });
  assert.equal(stepLeague.kind, 'league');
  assert.match(stepLeague.text, /Wait for League/i);
});

test('formatCutoffCountdown, formatGpsQuality, and formatActionableError return concise readable strings', () => {
  const base = Date.parse('2027-01-01T12:00:00Z');
  assert.equal(formatCutoffCountdown('2027-01-01T13:23:00Z', base), '1h 23m');
  assert.equal(formatCutoffCountdown('2027-01-01T12:08:05Z', base), '08:05');
  assert.equal(formatCutoffCountdown('2027-01-01T11:59:00Z', base), 'Cutoff passed');

  assert.equal(formatGpsQuality({ mode: 'manual', status: 'manual', accuracyM: null, maxAccuracyM: 25 }).label, 'Manual');
  assert.equal(formatGpsQuality({ mode: 'gps', status: 'waiting', accuracyM: null, maxAccuracyM: 25 }).label, 'GPS wait');
  assert.equal(formatGpsQuality({ mode: 'gps', status: 'blocked', accuracyM: null, maxAccuracyM: 25 }).tone, 'bad');
  assert.equal(formatGpsQuality({ mode: 'gps', status: 'ok', accuracyM: 42, maxAccuracyM: 25 }).tone, 'warn');
  assert.equal(formatGpsQuality({ mode: 'gps', status: 'ok', accuracyM: 9, maxAccuracyM: 25 }).tone, 'good');

  const formatted = formatActionableError('Network error.\nCheck your connection.\nTry again.', 'retry');
  const sentences = formatted.split(/[.!?]+/).filter((s) => s.trim().length > 0);
  assert.equal(sentences.length, 1, `expected single sentence, got: ${formatted}`);
  assert.match(formatted, /try|check|reload|ask|move|connect/i);
});

test('computeCampusMapPoints and menu/map/help templates render required Spec 11 state', () => {
  const world: Pick<WorldData, 'width' | 'height' | 'grid' | 'buildings' | 'gps'> = {
    width: 120,
    height: 120,
    grid: new Array(120 * 120).fill(0),
    buildings: sampleBuildings,
    gps: {
      homeLat: 21.1,
      homeLon: 79.0,
      epsgCode: 32644,
      originEasting: 0,
      originNorthing: 0,
      minEasting: 0,
      maxNorthing: 0,
      metersPerTile: 3,
      rotationDeg: 0,
    },
  };
  world.grid[50 * 120 + 50] = 2; // tall grass

  const badges = createDefaultBadges().map((b) => (b.id === 'stone' ? { ...b, earned: true } : b));
  const points = computeCampusMapPoints({
    world,
    gyms: eventConfig.gyms.slice(0, 3),
    badges,
    cooldowns: { water: 120_000 },
    playerRow: 100,
    playerCol: 100,
    playerFacing: 'up',
    nowMs: 60_000,
  });

  const rock = points.gyms.find((g) => g.gymId === 'rock')!;
  const water = points.gyms.find((g) => g.gymId === 'water')!;
  const electric = points.gyms.find((g) => g.gymId === 'electric')!;
  assert.equal(rock.state, 'done');
  assert.equal(water.state, 'cooldown');
  assert.equal(water.cooldownSec, 60);
  assert.equal(electric.state, 'ready');
  assert.equal(points.centres.length, 1);
  assert.ok(points.grassCells.length >= 1);

  const mapHtml = mapModalHtml({ points });
  assert.match(mapHtml, /Rock Gym/);
  assert.match(mapHtml, /DONE/);
  assert.match(mapHtml, /1:00/);
  assert.match(mapHtml, /READY/);
  assert.match(mapHtml, /PokéCenter Rest Hall/);
  assert.match(mapHtml, /pg-map-you/);

  const menuHtml = menuModalHtml({ badgesEarned: 1, badgesRequired: 4, leagueQualified: false, pocketActive: false });
  assert.match(menuHtml, /data-menu-action="party"/);
  assert.match(menuHtml, /data-menu-action="bag"/);
  assert.match(menuHtml, /data-menu-action="map"/);
  assert.match(menuHtml, /data-menu-action="pvp"/);
  assert.match(menuHtml, /data-menu-action="help"/);

  const helpHtml = helpModalHtml({
    playerName: 'ASHA',
    eventCode: 'K7QMPD',
    helpdeskLocation: 'Main Lobby Helpdesk',
    online: true,
    badgesEarned: 2,
    badgesRequired: 4,
  });
  assert.match(helpHtml, /ASHA/);
  assert.match(helpHtml, /K7QMPD/);
  assert.match(helpHtml, /Main Lobby Helpdesk/);
  assert.match(helpHtml, /My game is stuck/);
});

test('triggerGameStuckReset preserves auth, save, and pending gym results while flagging resync and reloading', () => {
  const storage = createMemoryStorage();
  storage.setItem(AUTH_STORAGE_KEY, '{"playerId":"p1","token":"t1"}');
  storage.setItem(SAVE_STORAGE_KEY, '{"version":3,"baseVersion":2,"dirty":true,"state":{}}');
  storage.setItem(GYM_PENDING_RESULTS_KEY, '[{"ticketId":"t"}]');

  let reloaded = false;
  let disconnected = false;
  triggerGameStuckReset(
    storage,
    () => {
      reloaded = true;
    },
    () => {
      disconnected = true;
    }
  );

  assert.equal(disconnected, true);
  assert.equal(reloaded, true);
  assert.equal(storage.getItem(RESYNC_FLAG_KEY), '1');
  assert.equal(storage.getItem(AUTH_STORAGE_KEY), '{"playerId":"p1","token":"t1"}');
  assert.equal(storage.getItem(SAVE_STORAGE_KEY), '{"version":3,"baseVersion":2,"dirty":true,"state":{}}');
  assert.equal(storage.getItem(GYM_PENDING_RESULTS_KEY), '[{"ticketId":"t"}]');
});

test('player build removes debug buttons, coords, gyro, spin, view toggles, mart/money, and alert()', () => {
  const mainSrc = fs.readFileSync(path.join(ROOT, 'client/src/main.ts'), 'utf8');
  const hudSrc = fs.readFileSync(path.join(ROOT, 'client/src/gameHud.ts'), 'utf8');
  const styleSrc = fs.readFileSync(path.join(ROOT, 'client/src/style.css'), 'utf8');

  const forbiddenInMain = [
    'btn-battle-test',
    'btn-gyro',
    'btn-orient',
    'btn-rot-l',
    'btn-rot-r',
    'btn-view',
    'btn-center',
    'btn-pokecenter',
    'btn-tools-toggle',
    'tools-drawer',
    'coords-line',
    'Wild Battle',
    'Paper Mario world spin',
    'bindCompassAction',
    'deviceorientation',
    'alert(',
  ];
  for (const token of forbiddenInMain) {
    assert.equal(mainSrc.includes(token), false, `main.ts must not contain debug/removed token: ${token}`);
  }

  const forbiddenInHud = [
    'fr-btn-compass',
    'bindCompassAction',
    'setCompassActive',
    'martModalHtml',
    'GRID (',
    'alert(',
  ];
  for (const token of forbiddenInHud) {
    assert.equal(hudSrc.includes(token), false, `gameHud.ts must not contain debug/removed token: ${token}`);
  }

  // Zero alert() across client/src and server/
  const walkFiles = (dir: string): string[] => {
    const out: string[] = [];
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) out.push(...walkFiles(full));
      else if (/\.(ts|js|mjs)$/.test(ent.name)) out.push(full);
    }
    return out;
  };
  for (const file of [...walkFiles(path.join(ROOT, 'client/src')), ...walkFiles(path.join(ROOT, 'server'))]) {
    const src = fs.readFileSync(file, 'utf8');
    assert.equal(/\balert\s*\(/.test(src), false, `alert() forbidden in ${file}`);
  }

  // Required Spec 11 HUD anchors & 44px touch target sizing
  assert.match(mainSrc, /pg-outdoor-hud/);
  assert.match(mainSrc, /pg-next-step/);
  assert.match(mainSrc, /pg-cutoff-badge/);
  assert.match(mainSrc, /pg-badges-badge/);
  assert.match(mainSrc, /pg-gps-badge/);
  assert.match(mainSrc, /fr-btn-help/);
  assert.match(styleSrc, /min-height:\s*4[4-9]px|min-height:\s*5[0-9]px/);
  assert.match(styleSrc, /max-width:\s*400px|max-width:\s*420px|max-width:\s*480px/);
});

test('auth_ok exposes playerEventCode at top level for Help screen while keeping record.eventCode stripped', async () => {
  const tmpDir = fs.mkdtempSync(path.join(ROOT, 'server/data/tmp-spec11-'));
  const storePath = path.join(tmpDir, 'store.json');
  const backupDir = path.join(tmpDir, 'backups');
  const srv = createPokeGridServer({
    storePath,
    backupDir,
    db,
    config: { ...eventConfig, helpdeskLocation: 'Auditorium Desk B' },
    world: {
      width: 20,
      height: 20,
      playerStart: [10, 10],
      grid: new Array(400).fill(0),
      collision: new Array(400).fill(0),
    },
  });
  let ws: WebSocket | null = null;
  try {
    await new Promise<void>((resolve) => srv.server.listen(0, '127.0.0.1', resolve));
    const addr = srv.server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    srv.store.registerEventCodes(['HLP234']);
    srv.store.saveNow();

    const joinRes = await fetch(`http://127.0.0.1:${port}/api/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ eventCode: 'HLP234', name: 'ASHA' }),
    });
    const joined = (await joinRes.json()) as { ok: boolean; playerId: string; token: string };
    assert.equal(joined.ok, true);

    ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    await new Promise<void>((resolve, reject) => {
      ws!.once('open', resolve);
      ws!.once('error', reject);
    });
    const authP = new Promise<Record<string, unknown>>((resolve) => {
      ws!.on('message', (data) => {
        const parsed = JSON.parse(String(data)) as Record<string, unknown>;
        if (parsed.type === 'auth_ok') resolve(parsed);
      });
    });
    ws.send(JSON.stringify({ type: 'auth', playerId: joined.playerId, token: joined.token }));
    const authOk = await authP;
    assert.equal('eventCode' in (authOk.record as Record<string, unknown>), false);
    assert.equal(authOk.playerEventCode, 'HLP234');
    assert.equal((authOk.config as EventConfig).helpdeskLocation, 'Auditorium Desk B');
  } finally {
    ws?.close();
    await srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('arrow keys and on-screen dpad are gated behind ?debug=1 mode', () => {
  const mainSrc = fs.readFileSync(path.join(ROOT, 'client/src/main.ts'), 'utf8');
  assert.ok(mainSrc.includes("const isDebugMode = new URLSearchParams(window.location.search).get('debug') === '1'"));
  assert.ok(mainSrc.includes('if (isDebugMode) {\n    app.appendChild(dpad);'));
  assert.ok(mainSrc.includes("if (!isDebugMode || movementMode === 'gps') return;"));
});
