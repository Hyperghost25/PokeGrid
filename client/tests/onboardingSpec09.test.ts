import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

import { createPokeGridServer } from '../../server/index.ts';
import { calculateCatchAttempt } from '../src/core/battle.ts';
import { createInitialGameState } from '../src/core/gameState.ts';
import { createMon } from '../src/core/monster.ts';
import { createSeededRng } from '../src/core/rng.ts';
import {
  TUTORIAL_STEP,
  formatCutoffHHMM,
  formatRuleCardText,
  getInitialOnboardingParams,
  isInsideTutorialArea,
} from '../src/core/onboarding.ts';
import {
  BattleOutcome,
  FireRedWasmEngine,
  HostInputMode,
  resolveItemId,
  resolveSpeciesId,
} from '../src/wasm/fireredWasmClient.ts';
import type { FireRedDatabase } from '../src/data/fireredTypes.ts';
import type { EventConfig } from '../../shared/protocol.ts';
import type { WorldData } from '../src/types.ts';
import { SEM_OPEN_GROUND } from '../src/types.ts';
import { createDefaultProfile } from '../src/trainerProfile.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');
const DB = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'client', 'public', 'data', 'firered_db.json'), 'utf8')
) as FireRedDatabase;
const CONFIG = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'shared', 'eventConfig.json'), 'utf8')
) as EventConfig & Record<string, unknown>;
const WASM_PATH = path.join(ROOT, 'client', 'public', 'wasm', 'firered.wasm');

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeFlatWorld(): WorldData {
  const width = 40;
  const height = 40;
  return {
    width,
    height,
    gps: JSON.parse(fs.readFileSync(path.join(ROOT, 'client', 'public', 'world.json'), 'utf8')).gps,
    playerStart: [20, 20],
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

test('Spec 09 config & pure helpers: rule card wording, late joiner params, indoor area, and guaranteed catch (TS)', () => {
  assert.equal(CONFIG.lateStarterLevel, 12);
  assert.equal(CONFIG.lateStartBalls, 20);
  assert.equal(typeof CONFIG.tutorialWalkSteps, 'number');

  const hhmm = formatCutoffHHMM('2027-01-01T14:40:00+05:30');
  assert.match(hhmm, /^\d{2}:\d{2}$/);
  const rule = formatRuleCardText('2027-01-01T14:40:00+05:30');
  assert.equal(
    rule,
    `Walk to tall grass to catch. Win 4 of 6 gyms before ${hhmm}. Then play in the league.`
  );

  const normal = getInitialOnboardingParams(false, CONFIG as never);
  assert.equal(normal.starterLevel, 8);
  assert.equal(normal.startBalls, 15);
  const late = getInitialOnboardingParams(true, CONFIG as never);
  assert.equal(late.starterLevel, 12);
  assert.equal(late.startBalls, 20);

  assert.equal(isInsideTutorialArea(20, 20, [20, 20], 4), true);
  assert.equal(isInsideTutorialArea(24, 24, [20, 20], 4), true);
  assert.equal(isInsideTutorialArea(25, 20, [20, 20], 4), false);

  // Guaranteed catch always catches even Mewtwo at full HP with a regular Poke Ball and worst RNG
  const mewtwo = createMon(DB, 'mewtwo', 50, undefined, createSeededRng(1));
  mewtwo.hp = mewtwo.maxHp;
  const worstRng = { next: () => 0.999999 };
  const normalRes = calculateCatchAttempt(DB, mewtwo, 'poke_ball', {}, worstRng);
  assert.equal(normalRes.caught, false);
  const guaranteedRes = calculateCatchAttempt(
    DB,
    mewtwo,
    'poke_ball',
    { guaranteedCatch: true },
    worstRng
  );
  assert.equal(guaranteedRes.caught, true);
  assert.equal(guaranteedRes.shakes, 3);
});

test('Spec 09 firered.wasm: fr_set_guaranteed_catch(1) catches Mewtwo at full HP with a Poke Ball', async () => {
  const bytes = fs.readFileSync(WASM_PATH);
  const wasm = await FireRedWasmEngine.fromBytes(bytes);
  assert.equal(typeof wasm.exports.fr_set_guaranteed_catch, 'function');

  const profile = createDefaultProfile();
  profile.starterSpecies = 'charmander';
  const state = createInitialGameState(profile, DB, createSeededRng(7));
  wasm.syncStateToWasm(state, DB);
  wasm.setGuaranteedCatch(true);
  wasm.setEnemyMon(0, resolveSpeciesId(DB, 'mewtwo'), 50, [93]);
  wasm.startWildBattle('grass');

  const pokeBallId = resolveItemId(DB, 'poke_ball');
  let mode = wasm.stepUntilInput(600);
  assert.equal(mode, HostInputMode.ACTION);
  wasm.submitInput(HostInputMode.ACTION, 1, 0); // BAG
  mode = wasm.stepUntilInput(200);
  assert.equal(mode, HostInputMode.BAG);
  wasm.submitInput(HostInputMode.BAG, pokeBallId, 0);

  mode = wasm.stepUntilInput(2400);
  assert.equal(mode, HostInputMode.OVER);
  assert.equal(wasm.getBattleOutcome(), BattleOutcome.CAUGHT);
});

test('Spec 09 server E2E: tutorialStep persistence, reload resume, indoor bounds, idempotent rewards, release, and late joiners', async () => {
  const dir = makeTempDir('pg-onb-');
  const prevPw = process.env.ORGANISER_PASSWORD;
  process.env.ORGANISER_PASSWORD = 'org-pw-spec09';
  const authHeaders = {
    'Content-Type': 'application/json',
    Authorization: 'Bearer org-pw-spec09',
  };

  const instance = createPokeGridServer({
    storePath: path.join(dir, 'store.json'),
    backupDir: path.join(dir, 'backups'),
    world: makeFlatWorld(),
    config: structuredClone(CONFIG) as never,
    db: DB,
  });
  await new Promise<void>((res) => instance.server.listen(0, '127.0.0.1', res));
  const port = (instance.server.address() as net.AddressInfo).port;
  instance.store.registerEventCodes(['EARLY2', 'LATE22']);
  instance.store.saveNow();

  const sockets: WebSocket[] = [];
  try {
    // 1. Early player joins
    const join1Res = await fetch(`http://127.0.0.1:${port}/api/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ eventCode: 'EARLY2', name: 'EARLY' }),
    });
    assert.equal(join1Res.status, 200);
    const j1 = (await join1Res.json()) as { playerId: string; token: string };

    let ws1 = await openWs(`ws://127.0.0.1:${port}/ws`);
    sockets.push(ws1);
    const auth1P = nextWsJson(ws1, (m) => m.type === 'auth_ok');
    ws1.send(JSON.stringify({ type: 'auth', playerId: j1.playerId, token: j1.token }));
    const auth1 = await auth1P;
    const rec1 = auth1.record as { tutorialStep: number; mode: string; lateJoiner?: boolean };
    assert.equal(rec1.tutorialStep, TUTORIAL_STEP.LOOK_AND_STARTER);
    assert.equal(rec1.mode, 'manual');
    assert.equal(Boolean(rec1.lateJoiner), false);
    assert.equal(auth1.eventReleased, false);

    // Send initial save (Lv 8, 15 balls)
    const prof1 = createDefaultProfile();
    prof1.name = 'EARLY';
    prof1.starterSpecies = 'squirtle';
    const state1 = createInitialGameState(prof1, DB, createSeededRng(10));
    const save1P = nextWsJson(ws1, (m) => m.type === 'save_ok');
    ws1.send(JSON.stringify({ type: 'sync_state', version: 1, state: state1 }));
    await save1P;

    // Pick starter -> step 2 (indoor movement)
    const tut2P = nextWsJson(ws1, (m) => m.type === 'tutorial_update');
    ws1.send(JSON.stringify({ type: 'tutorial_action', action: 'pick_starter' }));
    const tut2 = await tut2P;
    assert.equal(tut2.tutorialStep, TUTORIAL_STEP.INDOOR_WALK);

    // Reload resumes at step 2
    ws1.close();
    ws1 = await openWs(`ws://127.0.0.1:${port}/ws`);
    sockets.push(ws1);
    const resume2P = nextWsJson(ws1, (m) => m.type === 'auth_ok');
    ws1.send(JSON.stringify({ type: 'auth', playerId: j1.playerId, token: j1.token }));
    const resume2 = await resume2P;
    assert.equal((resume2.record as { tutorialStep: number }).tutorialStep, TUTORIAL_STEP.INDOOR_WALK);

    // Step outside indoor tutorial box is rejected; step inside is allowed
    const oobStepP = nextWsJson(ws1, (m) => m.type === 'error' && m.code === 'tutorial_bounds');
    ws1.send(JSON.stringify({ type: 'step', row: 35, col: 35, facing: 'down' }));
    await oobStepP;
    ws1.send(JSON.stringify({ type: 'step', row: 21, col: 20, facing: 'down' }));
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(instance.store.getPlayer(j1.playerId)?.pos.row, 21);

    // Complete walk twice -> reward applied ONLY ONCE
    const ballsBeforeWalk = instance.store.getPlayer(j1.playerId)!.state!.bag.capsules.poke_ball;
    const tut3aP = nextWsJson(ws1, (m) => m.type === 'tutorial_update');
    ws1.send(JSON.stringify({ type: 'tutorial_action', action: 'complete_walk' }));
    const tut3a = await tut3aP;
    assert.equal(tut3a.tutorialStep, TUTORIAL_STEP.GUARANTEED_CATCH);
    assert.ok(tut3a.rewardApplied);
    const ballsAfterWalk1 = instance.store.getPlayer(j1.playerId)!.state!.bag.capsules.poke_ball;
    assert.equal(ballsAfterWalk1, ballsBeforeWalk + Number(CONFIG.tutorialMoveBonusBalls ?? 2));

    const tut3bP = nextWsJson(ws1, (m) => m.type === 'tutorial_update');
    ws1.send(JSON.stringify({ type: 'tutorial_action', action: 'complete_walk' }));
    const tut3b = await tut3bP;
    assert.equal(tut3b.rewardApplied, null);
    assert.equal(instance.store.getPlayer(j1.playerId)!.state!.bag.capsules.poke_ball, ballsAfterWalk1);

    // Guaranteed catch step (idempotent reward)
    const tut4aP = nextWsJson(ws1, (m) => m.type === 'tutorial_update');
    ws1.send(JSON.stringify({ type: 'tutorial_action', action: 'complete_catch' }));
    const tut4a = await tut4aP;
    assert.equal(tut4a.tutorialStep, TUTORIAL_STEP.TRAINER_BATTLE);
    const ballsAfterCatch1 = instance.store.getPlayer(j1.playerId)!.state!.bag.capsules.poke_ball;
    assert.equal(ballsAfterCatch1, ballsAfterWalk1 + Number(CONFIG.tutorialCatchBonusBalls ?? 3));

    const tut4bP = nextWsJson(ws1, (m) => m.type === 'tutorial_update');
    ws1.send(JSON.stringify({ type: 'tutorial_action', action: 'complete_catch' }));
    const tut4b = await tut4bP;
    assert.equal(tut4b.rewardApplied, null);
    assert.equal(instance.store.getPlayer(j1.playerId)!.state!.bag.capsules.poke_ball, ballsAfterCatch1);

    // Trainer battle step (idempotent reward)
    const potionsBefore = instance.store.getPlayer(j1.playerId)!.state!.bag.items.potion;
    const tut5aP = nextWsJson(ws1, (m) => m.type === 'tutorial_update');
    ws1.send(JSON.stringify({ type: 'tutorial_action', action: 'complete_trainer' }));
    const tut5a = await tut5aP;
    assert.equal(tut5a.tutorialStep, TUTORIAL_STEP.RULE_CARD);
    const potionsAfter1 = instance.store.getPlayer(j1.playerId)!.state!.bag.items.potion;
    assert.equal(potionsAfter1, potionsBefore + Number(CONFIG.tutorialTrainerBonusPotions ?? 2));

    const tut5bP = nextWsJson(ws1, (m) => m.type === 'tutorial_update');
    ws1.send(JSON.stringify({ type: 'tutorial_action', action: 'complete_trainer' }));
    const tut5b = await tut5bP;
    assert.equal(tut5b.rewardApplied, null);
    assert.equal(instance.store.getPlayer(j1.playerId)!.state!.bag.items.potion, potionsAfter1);

    // Safety agreement -> waiting screen (event NOT released yet -> stays manual!)
    const tut6P = nextWsJson(ws1, (m) => m.type === 'tutorial_update');
    ws1.send(JSON.stringify({ type: 'tutorial_action', action: 'agree_safety' }));
    const tut6 = await tut6P;
    assert.equal(tut6.tutorialStep, TUTORIAL_STEP.WAITING);
    assert.equal(tut6.released, false);
    assert.equal(instance.store.getPlayer(j1.playerId)?.mode, 'manual');

    // Organiser releases event -> player pushed mode_update gps & tutorialStep DONE
    const modeP = nextWsJson(ws1, (m) => m.type === 'mode_update' && m.mode === 'gps');
    const relTutP = nextWsJson(ws1, (m) => m.type === 'tutorial_update' && m.released === true);
    const relRes = await fetch(`http://127.0.0.1:${port}/api/admin/event/release`, {
      method: 'POST',
      headers: authHeaders,
    });
    assert.equal(relRes.status, 200);
    await Promise.all([modeP, relTutP]);
    assert.equal(instance.store.getPlayer(j1.playerId)?.mode, 'gps');
    assert.equal(instance.store.getPlayer(j1.playerId)?.tutorialStep, TUTORIAL_STEP.DONE);

    // 2. Late joiner joins AFTER release: gets lateJoiner=true, Lv 12 / 20 balls valid, auto-released on safety agree
    const join2Res = await fetch(`http://127.0.0.1:${port}/api/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ eventCode: 'LATE22', name: 'LATE' }),
    });
    assert.equal(join2Res.status, 200);
    const j2 = (await join2Res.json()) as { playerId: string; token: string };
    const ws2 = await openWs(`ws://127.0.0.1:${port}/ws`);
    sockets.push(ws2);
    const auth2P = nextWsJson(ws2, (m) => m.type === 'auth_ok');
    ws2.send(JSON.stringify({ type: 'auth', playerId: j2.playerId, token: j2.token }));
    const auth2 = await auth2P;
    assert.equal((auth2.record as { lateJoiner?: boolean }).lateJoiner, true);
    assert.equal((auth2.record as { tutorialStep: number }).tutorialStep, TUTORIAL_STEP.LOOK_AND_STARTER);
    assert.equal(auth2.eventReleased, true);

    const prof2 = createDefaultProfile();
    prof2.name = 'LATE';
    prof2.starterSpecies = 'bulbasaur';
    const state2 = createInitialGameState(prof2, DB, createSeededRng(20), {
      starterLevel: 12,
      startBalls: 20,
    });
    const save2P = nextWsJson(ws2, (m) => m.type === 'save_ok');
    ws2.send(JSON.stringify({ type: 'sync_state', version: 1, state: state2 }));
    await save2P;

    for (const action of ['pick_starter', 'complete_walk', 'complete_catch', 'complete_trainer'] as const) {
      const p = nextWsJson(ws2, (m) => m.type === 'tutorial_update');
      ws2.send(JSON.stringify({ type: 'tutorial_action', action }));
      await p;
    }
    const lateModeP = nextWsJson(ws2, (m) => m.type === 'mode_update' && m.mode === 'gps');
    const lateAgreeP = nextWsJson(ws2, (m) => m.type === 'tutorial_update' && m.released === true);
    ws2.send(JSON.stringify({ type: 'tutorial_action', action: 'agree_safety' }));
    const lateAgree = await lateAgreeP;
    await lateModeP;
    assert.equal(lateAgree.tutorialStep, TUTORIAL_STEP.DONE);
    assert.equal(instance.store.getPlayer(j2.playerId)?.mode, 'gps');
  } finally {
    if (prevPw === undefined) delete process.env.ORGANISER_PASSWORD;
    else process.env.ORGANISER_PASSWORD = prevPw;
    for (const s of sockets) s.close();
    await instance.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Spec 09 client assets, SW cache, no intro replay, and skip defaults', () => {
  const swPath = path.join(ROOT, 'client', 'public', 'sw.js');
  assert.ok(fs.existsSync(swPath), 'service worker sw.js must exist');
  const swSrc = fs.readFileSync(swPath, 'utf8');
  assert.match(swSrc, /caches\.open/);
  assert.match(swSrc, /\/api\/admin\//);
  assert.match(swSrc, /\/api\/organiser\//);

  const onbCoreSrc = fs.readFileSync(path.join(ROOT, 'client', 'src', 'core', 'onboarding.ts'), 'utf8');
  assert.match(onbCoreSrc, /pokegrid-intro-seen/);
  const mainSrc = fs.readFileSync(path.join(ROOT, 'client', 'src', 'main.ts'), 'utf8');
  assert.match(mainSrc, /INTRO_SEEN_KEY/);
  assert.match(mainSrc, /registerServiceWorker/);
  assert.match(swSrc, /sw\.js|pokegrid-assets-v1/);

  const onbSrc = fs.readFileSync(path.join(ROOT, 'client', 'src', 'onboardingScreen.ts'), 'utf8');
  assert.match(onbSrc, /SKIP/i);

  const hudSrc = fs.readFileSync(path.join(ROOT, 'client', 'src', 'gameHud.ts'), 'utf8');
  assert.match(hudSrc, /setGuaranteedCatch/);
});
