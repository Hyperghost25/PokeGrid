import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

import { createInitialGameState, type GameState } from '../client/src/core/gameState.ts';
import { createSeededRng } from '../client/src/core/rng.ts';
import type { FireRedDatabase } from '../client/src/data/fireredTypes.ts';
import { createDefaultProfile } from '../client/src/trainerProfile.ts';
import { createPokeGridServer, type PokeGridServerInstance } from '../server/index.ts';
import { generateEventCodes } from '../server/scripts/makeCodes.ts';
import type { EventConfig, PlayerRecord, ServerMessage } from '../shared/protocol.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

export interface LoadtestOptions {
  bots: number;
  matches: number;
  durationSec: number;
  saveIntervalSec: number;
  maxP95Ms: number;
  url?: string;
  codesFile?: string;
}

export interface LoadtestReport {
  ok: boolean;
  bots: number;
  targetConcurrentMatches: number;
  durationSec: number;
  saveIntervalSec: number;
  peakActiveMatches: number;
  completedMatches: number;
  turnsResolved: number;
  savesAcked: number;
  savesLost: number;
  joinedOk: number;
  authOk: number;
  errors: number;
  latencySamples: number;
  latencyMinMs: number;
  latencyP50Ms: number;
  latencyP95Ms: number;
  latencyP99Ms: number;
  latencyMaxMs: number;
  maxP95Ms: number;
  failures: string[];
}

function parseArgs(argv: string[]): LoadtestOptions {
  const getFlag = (name: string): string | undefined => {
    const idx = argv.indexOf(`--${name}`);
    if (idx !== -1 && argv[idx + 1]) return argv[idx + 1];
    const eq = argv.find((a) => a.startsWith(`--${name}=`));
    return eq ? eq.slice(name.length + 3) : undefined;
  };

  const bots = Number(getFlag('bots') ?? process.env.LOADTEST_BOTS ?? 150);
  const matches = Number(getFlag('matches') ?? process.env.LOADTEST_MATCHES ?? 30);
  const durationSec = Number(getFlag('duration') ?? process.env.LOADTEST_DURATION_SEC ?? 1800);
  const saveIntervalSec = Number(getFlag('save-interval') ?? process.env.LOADTEST_SAVE_INTERVAL_SEC ?? 30);
  const maxP95Ms = Number(getFlag('max-p95-ms') ?? process.env.LOADTEST_MAX_P95_MS ?? 500);
  const url = getFlag('url') ?? process.env.LOADTEST_URL;
  const codesFile = getFlag('codes-file') ?? process.env.LOADTEST_CODES_FILE;

  return {
    bots: Math.max(2, Math.trunc(bots)),
    matches: Math.max(0, Math.min(Math.floor(bots / 2), Math.trunc(matches))),
    durationSec: Math.max(1, durationSec),
    saveIntervalSec: Math.max(1, saveIntervalSec),
    maxP95Ms: Math.max(1, maxP95Ms),
    ...(url ? { url: url.replace(/\/+$/, '') } : {}),
    ...(codesFile ? { codesFile } : {}),
  };
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface BotState {
  idx: number;
  name: string;
  eventCode: string;
  playerId: string;
  token: string;
  ws: WebSocket | null;
  state: GameState;
  homeRow: number;
  homeCol: number;
  row: number;
  col: number;
  stepToggle: boolean;
  serverVersion: number;
  pendingSaveSentAt: number | null;
  pendingSaveVersion: number | null;
  pendingSaveSteps: number;
  ackedVersion: number;
  ackedSteps: number;
  pendingAuthSentAt: number | null;
  pendingPvpSentAt: number | null;
  savesAcked: number;
  saveInFlight: boolean;
  activeMatchId: string | null;
  partnerIdx: number | null;
  isChallenger: boolean;
  rechallengeTimer: ReturnType<typeof setTimeout> | null;
}

export async function runLoadtest(opts: LoadtestOptions): Promise<LoadtestReport> {
  const db = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'client', 'public', 'data', 'firered_db.json'), 'utf8')
  ) as FireRedDatabase;
  const baseConfig = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'shared', 'eventConfig.json'), 'utf8')
  ) as EventConfig;

  let embeddedSrv: PokeGridServerInstance | null = null;
  let tmpDir: string | null = null;
  let storePath: string | null = null;
  let baseUrl = opts.url ?? '';
  let codes: string[] = [];

  if (!opts.url) {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pokegrid-loadtest-'));
    storePath = path.join(tmpDir, 'store.json');
    const backupDir = path.join(tmpDir, 'backups');
    const worldSize = 40;
    const config: EventConfig = {
      ...baseConfig,
      joinRateLimitPerIp: Math.max(baseConfig.joinRateLimitPerIp ?? 5, opts.bots * 4),
      joinRateLimitPerCode: Math.max(baseConfig.joinRateLimitPerCode ?? 5, 10),
    };
    embeddedSrv = createPokeGridServer({
      storePath,
      backupDir,
      db,
      config,
      world: {
        width: worldSize,
        height: worldSize,
        playerStart: [20, 20],
        grid: new Array(worldSize * worldSize).fill(2),
        collision: new Array(worldSize * worldSize).fill(0),
      },
      playersBroadcastIntervalMs: 1000,
      pvpTickIntervalMs: 250,
    });
    codes = generateEventCodes(opts.bots);
    embeddedSrv.store.registerEventCodes(codes);
    embeddedSrv.store.saveNow();
    await new Promise<void>((resolve) => embeddedSrv!.server.listen(0, '127.0.0.1', resolve));
    const addr = embeddedSrv.server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    baseUrl = `http://127.0.0.1:${port}`;
  } else {
    if (!opts.codesFile) {
      throw new Error('Provide --codes-file <path> when running against an external --url.');
    }
    codes = fs
      .readFileSync(opts.codesFile, 'utf8')
      .split(/\r?\n/)
      .map((line) => line.trim().split(',')[0].trim().toUpperCase())
      .filter((c) => c.length >= 6)
      .slice(0, opts.bots);
    if (codes.length < opts.bots) {
      throw new Error(`Expected ${opts.bots} codes in ${opts.codesFile}, found ${codes.length}.`);
    }
  }

  const wsUrl = baseUrl.replace(/^http/i, 'ws') + '/ws';
  const latencies: number[] = [];
  const failures: string[] = [];
  let joinedOk = 0;
  let authOk = 0;
  let errors = 0;
  let turnsResolved = 0;
  let completedMatches = 0;
  const activeMatches = new Set<string>();
  let peakActiveMatches = 0;
  let stopping = false;

  const bots: BotState[] = [];

  try {
    const starterPool = ['bulbasaur', 'charmander', 'squirtle', 'pikachu'] as const;
    // 1. Join bots in batches of 25
    for (let i = 0; i < opts.bots; i += 25) {
      const batch = [];
      for (let j = i; j < Math.min(opts.bots, i + 25); j++) {
        const name = `BOT${j + 1}`;
        const code = codes[j];
        batch.push(
          (async () => {
            const res = await fetch(`${baseUrl}/api/join`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ eventCode: code, name }),
            });
            const data = (await res.json()) as {
              ok: boolean;
              playerId?: string;
              token?: string;
              message?: string;
            };
            if (!res.ok || !data.ok || !data.playerId || !data.token) {
              errors += 1;
              failures.push(`join_failed:${name}:${data.message ?? res.status}`);
              return;
            }
            joinedOk += 1;
            const rng = createSeededRng(1000 + j);
            const profile = createDefaultProfile({
              hasCompletedOnboarding: true,
              name,
              starterSpecies: starterPool[j % starterPool.length],
            });
            const initState = createInitialGameState(profile, db, rng, {
              starterLevel: baseConfig.starterLevel,
              startBalls: baseConfig.startBalls,
              startPotions: baseConfig.startPotions,
            });
            const isPvp = j < opts.matches * 2;
            const pairId = Math.floor(j / 2);
            const isA = j % 2 === 0;
            const homeRow = isPvp ? 10 + (pairId % 10) * 2 : 12 + (j % 16);
            const homeCol = isPvp ? 10 + Math.floor(pairId / 10) * 6 + (isA ? 0 : 1) : 12 + ((j * 3) % 16);
            bots.push({
              idx: j,
              name,
              eventCode: code,
              playerId: data.playerId,
              token: data.token,
              ws: null,
              state: initState,
              homeRow,
              homeCol,
              row: homeRow,
              col: homeCol,
              stepToggle: false,
              serverVersion: 0,
              pendingSaveSentAt: null,
              pendingSaveVersion: null,
              pendingSaveSteps: 0,
              ackedVersion: 0,
              ackedSteps: 0,
              pendingAuthSentAt: null,
              pendingPvpSentAt: null,
              savesAcked: 0,
              saveInFlight: false,
              activeMatchId: null,
              partnerIdx: isPvp ? (isA ? j + 1 : j - 1) : null,
              isChallenger: isPvp && isA,
              rechallengeTimer: null,
            });
          })()
        );
      }
      await Promise.all(batch);
    }

    bots.sort((a, b) => a.idx - b.idx);

    const sendJson = (bot: BotState, payload: Record<string, unknown>) => {
      if (bot.ws && bot.ws.readyState === WebSocket.OPEN) {
        bot.ws.send(JSON.stringify(payload));
      }
    };

    const sendSave = (bot: BotState) => {
      if (bot.saveInFlight || !bot.ws || bot.ws.readyState !== WebSocket.OPEN) return;
      bot.state.stepsWalked += 1;
      const nextVersion = bot.serverVersion + 1;
      bot.saveInFlight = true;
      bot.pendingSaveSentAt = performance.now();
      bot.pendingSaveVersion = nextVersion;
      bot.pendingSaveSteps = bot.state.stepsWalked;
      sendJson(bot, { type: 'sync_state', version: nextVersion, state: bot.state });
    };

    const scheduleChallenge = (bot: BotState, delayMs = 200) => {
      if (stopping || !bot.isChallenger || bot.partnerIdx === null) return;
      if (bot.rechallengeTimer) clearTimeout(bot.rechallengeTimer);
      bot.rechallengeTimer = setTimeout(() => {
        bot.rechallengeTimer = null;
        if (stopping || bot.activeMatchId) return;
        const partner = bots[bot.partnerIdx!];
        if (!partner || partner.activeMatchId) {
          scheduleChallenge(bot, 300);
          return;
        }
        sendJson(bot, { type: 'pvp_challenge', targetPlayerId: partner.playerId });
      }, delayMs);
    };

    // 2. Connect WebSockets & authenticate
    const authDonePromises: Promise<void>[] = [];
    for (const bot of bots) {
      const p = new Promise<void>((resolve) => {
        let settled = false;
        const done = () => {
          if (!settled) {
            settled = true;
            resolve();
          }
        };
        const ws = new WebSocket(wsUrl);
        bot.ws = ws;
        ws.on('open', () => {
          bot.pendingAuthSentAt = performance.now();
          sendJson(bot, { type: 'auth', playerId: bot.playerId, token: bot.token });
        });
        ws.on('message', (raw) => {
          let msg: ServerMessage;
          try {
            msg = JSON.parse(String(raw)) as ServerMessage;
          } catch {
            errors += 1;
            return;
          }
          switch (msg.type) {
            case 'auth_ok':
              if (bot.pendingAuthSentAt !== null) {
                latencies.push(performance.now() - bot.pendingAuthSentAt);
                bot.pendingAuthSentAt = null;
              }
              authOk += 1;
              bot.serverVersion = msg.record.saveVersion;
              bot.ackedVersion = msg.record.saveVersion;
              bot.row = msg.record.pos.row;
              bot.col = msg.record.pos.col;
              // Move bot to its home spot before PvP pairing
              sendJson(bot, { type: 'step', row: bot.homeRow, col: bot.homeCol, facing: 'down' });
              bot.row = bot.homeRow;
              bot.col = bot.homeCol;
              sendSave(bot);
              done();
              break;
            case 'save_ok':
              if (bot.pendingSaveSentAt !== null) {
                latencies.push(performance.now() - bot.pendingSaveSentAt);
                bot.pendingSaveSentAt = null;
              }
              bot.saveInFlight = false;
              bot.serverVersion = msg.version;
              bot.ackedVersion = Math.max(bot.ackedVersion, msg.version);
              bot.ackedSteps = Math.max(bot.ackedSteps, bot.pendingSaveSteps);
              bot.savesAcked += 1;
              break;
            case 'save_conflict':
              bot.saveInFlight = false;
              bot.pendingSaveSentAt = null;
              bot.serverVersion = msg.version;
              break;
            case 'pvp_invite':
              sendJson(bot, { type: 'pvp_reply', challengeId: msg.challengeId, accept: true });
              break;
            case 'pvp_team_select':
              bot.activeMatchId = msg.matchId;
              activeMatches.add(msg.matchId);
              peakActiveMatches = Math.max(peakActiveMatches, activeMatches.size);
              if (!msg.waitingForOpponent) {
                const picks = Array.from({ length: msg.requiredCount }, (_, idx) => idx);
                sendJson(bot, { type: 'pvp_team', matchId: msg.matchId, partyIdx: picks });
              }
              break;
            case 'match_start':
              bot.activeMatchId = msg.matchId;
              activeMatches.add(msg.matchId);
              peakActiveMatches = Math.max(peakActiveMatches, activeMatches.size);
              if (!msg.waitingForOpponent && !msg.myNeedsSwitch) {
                bot.pendingPvpSentAt = performance.now();
                sendJson(bot, {
                  type: 'pvp_action',
                  matchId: msg.matchId,
                  turn: msg.turn ?? 1,
                  action: { kind: 'move', moveIdx: 0 },
                });
              }
              break;
            case 'pvp_state':
              if (msg.status === 'action_accepted' && bot.pendingPvpSentAt !== null) {
                latencies.push(performance.now() - bot.pendingPvpSentAt);
                bot.pendingPvpSentAt = null;
              }
              if (msg.status === 'cancelled') {
                activeMatches.delete(msg.matchId);
                bot.activeMatchId = null;
                if (bot.isChallenger) scheduleChallenge(bot, 300);
              }
              break;
            case 'turn_result':
              if (bot.pendingPvpSentAt !== null) {
                latencies.push(performance.now() - bot.pendingPvpSentAt);
                bot.pendingPvpSentAt = null;
              }
              if (bot.isChallenger) turnsResolved += 1;
              if (msg.winner !== null) {
                if (bot.isChallenger) completedMatches += 1;
                activeMatches.delete(msg.matchId);
                bot.activeMatchId = null;
                if (bot.isChallenger) scheduleChallenge(bot, 250);
              } else if (msg.needSwitch) {
                const team = (msg.myTeam as Array<{ hp: number }> | undefined) ?? [];
                const nextIdx = team.findIndex((m) => m.hp > 0);
                if (nextIdx >= 0) {
                  sendJson(bot, { type: 'pvp_switch', matchId: msg.matchId, partyIdx: nextIdx });
                }
              } else if (!msg.oppNeedsSwitch) {
                bot.pendingPvpSentAt = performance.now();
                sendJson(bot, {
                  type: 'pvp_action',
                  matchId: msg.matchId,
                  turn: msg.nextTurn ?? msg.turn + 1,
                  action: { kind: 'move', moveIdx: 0 },
                });
              }
              break;
            case 'pvp_switch_update':
              if (msg.winner) {
                if (bot.isChallenger) completedMatches += 1;
                activeMatches.delete(msg.matchId);
                bot.activeMatchId = null;
                if (bot.isChallenger) scheduleChallenge(bot, 250);
              } else if (!msg.myNeedsSwitch && !msg.oppNeedsSwitch) {
                bot.pendingPvpSentAt = performance.now();
                sendJson(bot, {
                  type: 'pvp_action',
                  matchId: msg.matchId,
                  turn: msg.turn,
                  action: { kind: 'move', moveIdx: 0 },
                });
              }
              break;
            case 'error':
              if (msg.code !== 'already_acted' && msg.code !== 'target_busy' && msg.code !== 'busy') {
                errors += 1;
                if (failures.length < 20) {
                  failures.push(`ws_error:${bot.name}:${msg.code}:${msg.message}`);
                }
              }
              if (msg.code === 'save_rejected') {
                bot.saveInFlight = false;
                bot.pendingSaveSentAt = null;
              }
              break;
          }
        });
        ws.on('error', () => {
          errors += 1;
          done();
        });
        ws.on('close', () => {
          done();
        });
      });
      authDonePromises.push(p);
    }

    await Promise.all(authDonePromises);
    await sleep(300);

    // 3. Kick off concurrent PvP matches
    for (const bot of bots) {
      if (bot.isChallenger) scheduleChallenge(bot, 50);
    }

    // 4. Walk + periodic save loop
    const endAt = Date.now() + opts.durationSec * 1000;
    const walkTimer = setInterval(() => {
      for (const bot of bots) {
        if (bot.activeMatchId) continue;
        bot.stepToggle = !bot.stepToggle;
        const nextCol = bot.homeCol + (bot.stepToggle ? 1 : 0);
        bot.col = nextCol;
        sendJson(bot, {
          type: 'step',
          row: bot.homeRow,
          col: nextCol,
          facing: bot.stepToggle ? 'right' : 'left',
        });
      }
    }, 2000);

    const saveTimer = setInterval(() => {
      for (const bot of bots) {
        sendSave(bot);
      }
    }, opts.saveIntervalSec * 1000);

    while (Date.now() < endAt) {
      await sleep(Math.min(500, Math.max(50, endAt - Date.now())));
    }

    stopping = true;
    clearInterval(walkTimer);
    clearInterval(saveTimer);
    for (const bot of bots) {
      if (bot.rechallengeTimer) clearTimeout(bot.rechallengeTimer);
    }

    // Trigger one final save round & wait briefly for acks
    for (const bot of bots) {
      if (!bot.saveInFlight) sendSave(bot);
    }
    await sleep(1500);

    for (const bot of bots) {
      try {
        bot.ws?.close();
      } catch {
        // Ignore close errors
      }
    }
    await sleep(200);

    // 5. Flush embedded server & check persisted store.json for zero lost saves
    let savesLost = 0;
    if (embeddedSrv && storePath) {
      await embeddedSrv.close();
      embeddedSrv = null;
      const disk = JSON.parse(fs.readFileSync(storePath, 'utf8')) as {
        players?: Record<string, PlayerRecord>;
      };
      const playersMap = disk.players ?? {};
      for (const bot of bots) {
        const rec = playersMap[bot.playerId];
        if (!rec || rec.saveVersion < bot.ackedVersion || (rec.state?.stepsWalked ?? 0) < bot.ackedSteps) {
          savesLost += 1;
          if (failures.length < 20) {
            failures.push(
              `lost_save:${bot.name}:acked=v${bot.ackedVersion}/s${bot.ackedSteps}:disk=v${rec?.saveVersion ?? -1}/s${rec?.state?.stepsWalked ?? -1}`
            );
          }
        }
      }
    }

    const sorted = [...latencies].sort((a, b) => a - b);
    const p50 = percentile(sorted, 50);
    const p95 = percentile(sorted, 95);
    const p99 = percentile(sorted, 99);
    const min = sorted.length > 0 ? Number(sorted[0].toFixed(2)) : 0;
    const max = sorted.length > 0 ? Number(sorted[sorted.length - 1].toFixed(2)) : 0;
    const savesAcked = bots.reduce((sum, b) => sum + b.savesAcked, 0);

    if (joinedOk !== opts.bots) failures.push(`joined_incomplete:${joinedOk}/${opts.bots}`);
    if (authOk !== opts.bots) failures.push(`auth_incomplete:${authOk}/${opts.bots}`);
    if (p95 >= opts.maxP95Ms) failures.push(`p95_too_high:${p95}ms>=${opts.maxP95Ms}ms`);
    if (savesLost > 0) failures.push(`saves_lost:${savesLost}`);
    if (opts.matches > 0 && peakActiveMatches < opts.matches) {
      failures.push(`matches_below_target:${peakActiveMatches}/${opts.matches}`);
    }

    return {
      ok: failures.length === 0,
      bots: opts.bots,
      targetConcurrentMatches: opts.matches,
      durationSec: opts.durationSec,
      saveIntervalSec: opts.saveIntervalSec,
      peakActiveMatches,
      completedMatches,
      turnsResolved,
      savesAcked,
      savesLost,
      joinedOk,
      authOk,
      errors,
      latencySamples: sorted.length,
      latencyMinMs: min,
      latencyP50Ms: p50,
      latencyP95Ms: p95,
      latencyP99Ms: p99,
      latencyMaxMs: max,
      maxP95Ms: opts.maxP95Ms,
      failures,
    };
  } finally {
    for (const bot of bots) {
      if (bot.rechallengeTimer) clearTimeout(bot.rechallengeTimer);
      try {
        bot.ws?.terminate();
      } catch {
        // Ignore terminate errors
      }
    }
    if (embeddedSrv) {
      await embeddedSrv.close().catch(() => {});
    }
    if (tmpDir) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const opts = parseArgs(process.argv.slice(2));
  console.log(
    `[loadtest] Starting: bots=${opts.bots}, matches=${opts.matches}, duration=${opts.durationSec}s, saveInterval=${opts.saveIntervalSec}s, maxP95=${opts.maxP95Ms}ms`
  );
  runLoadtest(opts)
    .then((report) => {
      console.log(JSON.stringify(report, null, 2));
      if (!report.ok) {
        console.error(`[loadtest] FAILED: ${report.failures.join(', ')}`);
        process.exit(1);
      }
      console.log('[loadtest] PASS');
    })
    .catch((err) => {
      console.error('[loadtest] CRASHED:', err);
      process.exit(1);
    });
}
