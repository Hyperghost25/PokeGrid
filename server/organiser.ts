import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { healTeam } from '../client/src/core/gameState.ts';
import { findNearestWalkable } from '../client/src/core/overworld.ts';
import { TUTORIAL_STEP } from '../client/src/core/onboarding.ts';
import type { WorldData } from '../client/src/types.ts';
import type { EventConfig, PlayerRecord, ServerMessage } from '../shared/protocol.ts';
import { generateToken, hashToken } from './auth.ts';
import type { GymManager } from './gyms.ts';
import type { LeagueManager, LeagueActionResult } from './league.ts';
import type { PvpManager } from './pvp.ts';
import { generateEventCodes } from './scripts/makeCodes.ts';
import type { JsonStore } from './store.ts';

const MAX_WORLD_BODY_BYTES = 8 * 1024 * 1024;
const MAX_ADMIN_BODY_BYTES = 64 * 1024;

export interface OrganiserWorldRef {
  width: number;
  height: number;
  playerStart: [number, number];
  grid: number[];
  collision: number[];
  [key: string]: unknown;
}

export interface OrganiserHooks {
  now: () => number;
  config?: EventConfig;
  world?: OrganiserWorldRef;
  worldPath?: string;
  distDir?: string;
  gyms?: GymManager;
  pvp?: PvpManager;
  isPlayerOnline?: (playerId: string) => boolean;
  getOnlineCount?: () => number;
  getErrorsPerMinute?: () => number;
  sendToPlayer?: (playerId: string, msg: ServerMessage) => void;
  broadcastAll?: (msg: ServerMessage) => void;
  disconnectPlayer?: (playerId: string, code: number, reason: string) => void;
  onModeChanged?: (rec: PlayerRecord, mode: 'manual' | 'gps', expiresAt: number | null) => void;
  onWorldSaved?: (nextWorld: OrganiserWorldRef) => void;
}

function getConfiguredOrganiserPassword(): string {
  return (process.env.ORGANISER_PASSWORD || process.env.ADMIN_TOKEN || '').trim();
}

function constantTimeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ab.length === 0 || ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

/**
 * Checks organiser password from ORGANISER_PASSWORD (or legacy ADMIN_TOKEN) on EVERY call.
 * Fails closed (returns false -> HTTP 401) whenever unset or mismatched.
 */
export function isAdminAuthorized(req: IncomingMessage): boolean {
  const configured = getConfiguredOrganiserPassword();
  if (!configured) return false;
  const auth = req.headers.authorization ?? '';
  if (auth.startsWith('Bearer ') && constantTimeEqual(auth.slice(7).trim(), configured)) {
    return true;
  }
  const headerPw = req.headers['x-organiser-password'];
  if (typeof headerPw === 'string' && constantTimeEqual(headerPw.trim(), configured)) {
    return true;
  }
  return false;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function readJsonBody(req: IncomingMessage, maxBytes: number): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; status: number; error: string }> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let aborted = false;
    req.on('data', (chunk: Buffer) => {
      if (aborted) return;
      total += chunk.length;
      if (total > maxBytes) {
        aborted = true;
        req.destroy();
        resolve({ ok: false, status: 413, error: 'payload_too_large' });
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (aborted) return;
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        const parsed = text ? JSON.parse(text) : {};
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          resolve({ ok: false, status: 400, error: 'invalid_json_object' });
          return;
        }
        resolve({ ok: true, data: parsed as Record<string, unknown> });
      } catch {
        resolve({ ok: false, status: 400, error: 'invalid_json' });
      }
    });
    req.on('error', () => {
      if (!aborted) resolve({ ok: false, status: 400, error: 'read_error' });
    });
  });
}

function writeWorldAtomic(targetPath: string, content: string): void {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${targetPath}.tmp`;
  const fd = fs.openSync(tmpPath, 'w');
  try {
    fs.writeFileSync(fd, content, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmpPath, targetPath);
}

function sendLeagueResult(res: ServerResponse, result: LeagueActionResult): void {
  if (result.ok) {
    sendJson(res, 200, { ok: true, ...(result.playerId ? { playerId: result.playerId } : {}), league: result.snapshot });
    return;
  }
  sendJson(res, 400, { ok: false, code: result.code, message: result.message });
}

function audit(
  store: JsonStore | undefined,
  hooks: OrganiserHooks | undefined,
  action: string,
  details: string,
  targetId?: string | null
): void {
  if (!store) return;
  const now = hooks?.now ? hooks.now() : Date.now();
  store.recordAudit({ at: now, actor: 'organiser', action, targetId: targetId ?? null, details });
  store.scheduleSave();
}

function emitConfigUpdate(store: JsonStore, hooks: OrganiserHooks): void {
  if (!hooks.config || !hooks.broadcastAll) return;
  const es = store.getEventState();
  hooks.broadcastAll({
    type: 'config_update',
    config: hooks.config,
    eventReleased: es.released,
    eventPaused: es.paused,
    pauseReason: es.pauseReason,
  });
}

function highestLevelOf(rec: PlayerRecord): number {
  const party = rec.state?.party ?? [];
  let max = 0;
  for (const m of party) {
    if (m.level > max) max = m.level;
  }
  return max;
}

/**
 * Organiser admin API (Spec 10).
 * Every /api/organiser/* and /api/admin/* route checks ORGANISER_PASSWORD / ADMIN_TOKEN.
 */
export function handleOrganiserRequest(
  req: IncomingMessage,
  res: ServerResponse,
  store?: JsonStore,
  league?: LeagueManager,
  hooks?: OrganiserHooks
): boolean {
  const rawUrl = req.url ?? '/';
  const parsedUrl = new URL(rawUrl, 'http://localhost');
  const pathname = parsedUrl.pathname;

  if (!pathname.startsWith('/api/admin/') && !pathname.startsWith('/api/organiser/')) {
    return false;
  }

  // Always check organiser password first on EVERY endpoint (fail closed).
  if (!isAdminAuthorized(req)) {
    sendJson(res, 401, {
      ok: false,
      error: 'unauthorized',
      message: 'Valid organiser password required.',
    });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/organiser/login') {
    audit(store, hooks, 'organiser_login', 'Organiser signed in');
    sendJson(res, 200, { ok: true });
    return true;
  }

  if (!store) {
    sendJson(res, 500, { ok: false, error: 'store_unavailable' });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/admin/rejected-saves') {
    sendJson(res, 200, { ok: true, rejectedSaves: store.getRejectedSaves() });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/admin/audit') {
    const entries = store.getAuditLog().slice(-300).reverse();
    sendJson(res, 200, { ok: true, entries });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/admin/gyms') {
    const liveCodes = hooks?.gyms?.getAllLiveCodes() ?? {};
    const gyms = (hooks?.config?.gyms ?? []).map((g) => ({
      gymId: g.gymId,
      name: g.name,
      badgeId: g.badgeId,
      buildingId: g.buildingId,
      code: liveCodes[g.gymId] ?? g.code,
    }));
    sendJson(res, 200, { ok: true, gyms });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/admin/players') {
    const q = (parsedUrl.searchParams.get('q') ?? '').trim().toLowerCase();
    const rejCounts = new Map<string, number>();
    for (const rej of store.getRejectedSaves()) {
      rejCounts.set(rej.playerId, (rejCounts.get(rej.playerId) ?? 0) + 1);
    }
    const now = hooks?.now ? hooks.now() : Date.now();
    const list = Array.from(store.getAllPlayers())
      .filter((p) => {
        if (!q) return true;
        return (
          p.name.toLowerCase().includes(q) ||
          (p.eventCode ?? '').toLowerCase().includes(q) ||
          p.playerId.toLowerCase().includes(q)
        );
      })
      .map((p) => ({
        playerId: p.playerId,
        name: p.name,
        eventCode: p.eventCode ?? null,
        badges: p.badges.map((b) => b.gymId),
        badgeCount: p.badges.length,
        level: highestLevelOf(p),
        lastPosition: { row: p.pos.row, col: p.pos.col, facing: p.pos.facing },
        lastSeen: p.lastSeen,
        online: hooks?.isPlayerOnline ? hooks.isPlayerOnline(p.playerId) : false,
        mode: p.mode,
        modeExpiresAt: p.modeExpiresAt ?? null,
        rejectedSaves: rejCounts.get(p.playerId) ?? 0,
        qualifiedAt: p.qualifiedAt,
        tutorialStep: p.tutorialStep,
        lateJoiner: Boolean(p.lateJoiner),
        cooldowns: Object.entries(p.cooldowns)
          .filter(([, until]) => until > now)
          .map(([gymId, until]) => ({ gymId, until })),
        inBattle:
          Boolean(hooks?.pvp?.getActiveMatchId(p.playerId)) ||
          Boolean(hooks?.gyms?.hasActiveTicket(p.playerId, now)),
      }))
      .sort((a, b) => b.lastSeen - a.lastSeen);
    sendJson(res, 200, { ok: true, players: list });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/admin/stats') {
    const players = Array.from(store.getAllPlayers());
    const badgeDistribution: Record<string, number> = { '0': 0, '1': 0, '2': 0, '3': 0, '4+': 0 };
    for (const p of players) {
      const c = p.badges.length;
      if (c >= 4) badgeDistribution['4+'] += 1;
      else badgeDistribution[String(c)] += 1;
    }
    const es = store.getEventState();
    const rawStats = es.gymStats ?? {};
    const liveCodes = hooks?.gyms?.getAllLiveCodes() ?? {};
    const gymStats = (hooks?.config?.gyms ?? []).map((g) => {
      const s = rawStats[g.gymId] ?? { battles: 0, wins: 0, losses: 0 };
      const winRate = s.battles > 0 ? Math.round((s.wins / s.battles) * 1000) / 10 : 0;
      return {
        gymId: g.gymId,
        name: g.name,
        badgeId: g.badgeId,
        code: liveCodes[g.gymId] ?? g.code,
        battles: s.battles,
        wins: s.wins,
        losses: s.losses,
        winRate,
      };
    });
    sendJson(res, 200, {
      ok: true,
      onlineCount: hooks?.getOnlineCount ? hooks.getOnlineCount() : 0,
      totalPlayers: players.length,
      badgeDistribution,
      gymStats,
      errorsPerMinute: hooks?.getErrorsPerMinute ? hooks.getErrorsPerMinute() : 0,
      xpMultiplier: hooks?.config?.xpMultiplier ?? 1,
      qualificationCutoff: hooks?.config?.qualificationCutoff ?? null,
      released: es.released,
      releasedAt: es.releasedAt,
      paused: es.paused,
      pauseReason: es.pauseReason,
      leaguePhase: league?.getPublicSnapshot().phase ?? 'idle',
      rejectedSavesCount: store.getRejectedSaves().length,
    });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/admin/save-world') {
    void readJsonBody(req, MAX_WORLD_BODY_BYTES).then((parsed) => {
      if (!parsed.ok) {
        sendJson(res, parsed.status, { ok: false, error: parsed.error });
        return;
      }
      const next = parsed.data;
      if (
        !Array.isArray(next.grid) ||
        !Array.isArray(next.collision) ||
        !Array.isArray(next.buildings) ||
        typeof next.width !== 'number' ||
        typeof next.height !== 'number' ||
        !Array.isArray(next.playerStart)
      ) {
        sendJson(res, 400, { ok: false, error: 'invalid_world_payload' });
        return;
      }
      const compact = JSON.stringify(next);
      if (hooks?.worldPath) {
        writeWorldAtomic(hooks.worldPath, compact);
      }
      if (hooks?.distDir && fs.existsSync(hooks.distDir)) {
        writeWorldAtomic(path.join(hooks.distDir, 'world.json'), compact);
      }
      hooks?.onWorldSaved?.(next as OrganiserWorldRef);
      audit(
        store,
        hooks,
        'save_world',
        `Saved world (${next.width}x${next.height}, ${next.buildings.length} buildings)`
      );
      store.saveNow();
      sendJson(res, 200, {
        ok: true,
        buildings: next.buildings.length,
        trees: Array.isArray(next.trees) ? next.trees.length : 0,
      });
    });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/admin/codes/generate') {
    void readJsonBody(req, MAX_ADMIN_BODY_BYTES).then((parsed) => {
      if (!parsed.ok) {
        sendJson(res, parsed.status, { ok: false, error: parsed.error });
        return;
      }
      const count = Number(parsed.data.count ?? 20);
      if (!Number.isInteger(count) || count < 1 || count > 500) {
        sendJson(res, 400, { ok: false, code: 'invalid_count', message: 'count must be 1..500.' });
        return;
      }
      const codes = generateEventCodes(count, store.getAllEventCodes());
      store.registerEventCodes(codes);
      audit(store, hooks, 'codes_generate', `Generated ${codes.length} join codes`);
      store.saveNow();
      sendJson(res, 200, { ok: true, codes });
    });
    return true;
  }

  if (req.method === 'POST' && pathname.startsWith('/api/admin/player/')) {
    void readJsonBody(req, MAX_ADMIN_BODY_BYTES).then((parsed) => {
      if (!parsed.ok) {
        sendJson(res, parsed.status, { ok: false, error: parsed.error });
        return;
      }
      const body = parsed.data;
      const playerId = typeof body.playerId === 'string' ? body.playerId.trim() : '';
      if (!playerId) {
        sendJson(res, 400, { ok: false, code: 'invalid_player', message: 'playerId is required.' });
        return;
      }
      const rec = store.getPlayer(playerId);
      if (!rec) {
        sendJson(res, 404, { ok: false, code: 'unknown_player', message: 'Player not found.' });
        return;
      }
      const now = hooks?.now ? hooks.now() : Date.now();

      switch (pathname) {
        case '/api/admin/player/mode': {
          const mode = body.mode;
          if (mode !== 'manual' && mode !== 'gps') {
            sendJson(res, 400, { ok: false, code: 'invalid_args', message: 'mode (manual|gps) is required.' });
            return;
          }
          const durationSec =
            typeof body.durationSec === 'number' && Number.isFinite(body.durationSec) && body.durationSec > 0
              ? body.durationSec
              : null;
          const expiresAt = mode === 'manual' && durationSec !== null ? now + durationSec * 1000 : null;
          rec.mode = mode;
          rec.modeExpiresAt = expiresAt;
          audit(
            store,
            hooks,
            'player_mode',
            `Set ${rec.name} mode=${mode}${durationSec ? ` (${durationSec}s)` : ''}`,
            playerId
          );
          store.saveNow();
          hooks?.onModeChanged?.(rec, mode, expiresAt);
          sendJson(res, 200, { ok: true, playerId, mode, expiresAt });
          return;
        }
        case '/api/admin/player/move': {
          const row = Number(body.row);
          const col = Number(body.col);
          if (!Number.isFinite(row) || !Number.isFinite(col)) {
            sendJson(res, 400, { ok: false, code: 'invalid_coords', message: 'row and col are required.' });
            return;
          }
          const [wr, wc] = hooks?.world
            ? findNearestWalkable(Math.round(row), Math.round(col), hooks.world as unknown as WorldData)
            : [Math.round(row), Math.round(col)];
          rec.pos = { row: wr, col: wc, facing: rec.pos.facing };
          rec.lastSeen = now;
          audit(store, hooks, 'player_move', `Moved ${rec.name} to (${wr}, ${wc})`, playerId);
          store.saveNow();
          hooks?.sendToPlayer?.(playerId, {
            type: 'position_update',
            row: wr,
            col: wc,
            facing: rec.pos.facing,
            speedLocked: false,
            outOfBounds: false,
            warning: 'Moved by organiser.',
          });
          hooks?.sendToPlayer?.(playerId, {
            type: 'notice',
            text: `An organiser moved you to (${wr}, ${wc}).`,
            level: 'info',
          });
          sendJson(res, 200, { ok: true, playerId, row: wr, col: wc });
          return;
        }
        case '/api/admin/player/heal': {
          if (rec.state) {
            healTeam(rec.state.party, true);
            const targetPotions = hooks?.config?.startPotions ?? 5;
            const targetBalls = hooks?.config?.startBalls ?? 15;
            if ((rec.state.bag.items.potion ?? 0) < targetPotions) {
              rec.state.bag.items.potion = targetPotions;
            }
            if ((rec.state.bag.capsules.poke_ball ?? 0) < targetBalls) {
              rec.state.bag.capsules.poke_ball = targetBalls;
            }
            rec.saveVersion += 1;
            hooks?.sendToPlayer?.(playerId, {
              type: 'save_conflict',
              version: rec.saveVersion,
              state: rec.state,
            });
          }
          audit(store, hooks, 'player_heal', `Healed ${rec.name} and refilled supplies`, playerId);
          store.saveNow();
          hooks?.sendToPlayer?.(playerId, {
            type: 'notice',
            text: 'Your team was healed by an organiser!',
            level: 'info',
          });
          sendJson(res, 200, { ok: true, playerId });
          return;
        }
        case '/api/admin/player/badge': {
          const gymId = typeof body.gymId === 'string' ? body.gymId.trim() : '';
          const action = body.action === 'remove' ? 'remove' : 'grant';
          const gym = hooks?.config?.gyms.find((g) => g.gymId === gymId || g.badgeId === gymId);
          if (!gym) {
            sendJson(res, 400, { ok: false, code: 'unknown_gym', message: `Unknown gym '${gymId}'.` });
            return;
          }
          const required = hooks?.config?.badgesRequired ?? 4;
          if (action === 'grant') {
            if (!rec.badges.some((b) => b.gymId === gym.gymId || b.gymId === gym.badgeId)) {
              rec.badges.push({ gymId: gym.gymId, at: now });
            }
            delete rec.cooldowns[gym.gymId];
            if (rec.qualifiedAt === null && rec.badges.length >= required) {
              rec.qualifiedAt = now;
            }
            if (rec.state) {
              for (const b of rec.state.badges) {
                if (b.id === gym.badgeId || b.id === gym.gymId) b.earned = true;
              }
            }
            audit(store, hooks, 'player_badge', `Granted ${gym.gymId} (${gym.badgeId}) to ${rec.name}`, playerId);
            store.saveNow();
            hooks?.sendToPlayer?.(playerId, {
              type: 'badge_granted',
              gymId: gym.gymId,
              badgeId: gym.badgeId,
              total: rec.badges.length,
              qualified: rec.qualifiedAt !== null,
              qualifiedAt: rec.qualifiedAt,
            });
          } else {
            rec.badges = rec.badges.filter((b) => b.gymId !== gym.gymId && b.gymId !== gym.badgeId);
            if (rec.state) {
              for (const b of rec.state.badges) {
                if (b.id === gym.badgeId || b.id === gym.gymId) b.earned = false;
              }
            }
            audit(store, hooks, 'player_badge', `Removed ${gym.gymId} (${gym.badgeId}) from ${rec.name}`, playerId);
            store.saveNow();
            hooks?.sendToPlayer?.(playerId, {
              type: 'badge_revoked',
              gymId: gym.gymId,
              badgeId: gym.badgeId,
              total: rec.badges.length,
              qualified: rec.qualifiedAt !== null,
            });
          }
          league?.sendUpdateTo(playerId);
          sendJson(res, 200, {
            ok: true,
            playerId,
            gymId: gym.gymId,
            badgeId: gym.badgeId,
            badges: rec.badges.length,
            qualifiedAt: rec.qualifiedAt,
          });
          return;
        }
        case '/api/admin/player/qualified': {
          const qualified = Boolean(body.qualified);
          rec.qualifiedAt = qualified ? (rec.qualifiedAt ?? now) : null;
          audit(
            store,
            hooks,
            'player_qualified',
            `Set ${rec.name} qualified=${qualified}`,
            playerId
          );
          store.saveNow();
          hooks?.sendToPlayer?.(playerId, {
            type: 'notice',
            text: qualified
              ? 'An organiser marked you as qualified for the League!'
              : 'Your League qualification was updated by an organiser.',
            level: qualified ? 'info' : 'warn',
          });
          league?.sendUpdateTo(playerId);
          sendJson(res, 200, { ok: true, playerId, qualifiedAt: rec.qualifiedAt });
          return;
        }
        case '/api/admin/player/clear-cooldown': {
          const gymId = typeof body.gymId === 'string' && body.gymId.trim() ? body.gymId.trim() : null;
          if (gymId) delete rec.cooldowns[gymId];
          else rec.cooldowns = {};
          audit(
            store,
            hooks,
            'player_clear_cooldown',
            `Cleared ${gymId ?? 'all'} cooldown(s) for ${rec.name}`,
            playerId
          );
          store.saveNow();
          hooks?.sendToPlayer?.(playerId, { type: 'cooldowns_update', cooldowns: { ...rec.cooldowns } });
          hooks?.sendToPlayer?.(playerId, {
            type: 'notice',
            text: gymId ? `${gymId} gym cooldown cleared!` : 'All gym cooldowns cleared!',
            level: 'info',
          });
          sendJson(res, 200, { ok: true, playerId, cooldowns: rec.cooldowns });
          return;
        }
        case '/api/admin/player/unstick-battle': {
          const gymCleared = hooks?.gyms?.clearActiveTickets(playerId) ?? 0;
          const pvpCleared = hooks?.pvp?.cancelPlayerBattle(playerId, 'Battle cleared by organiser.') ?? false;
          audit(
            store,
            hooks,
            'player_unstick_battle',
            `Unstuck ${rec.name} (gymTickets=${gymCleared}, pvp=${pvpCleared})`,
            playerId
          );
          store.saveNow();
          hooks?.sendToPlayer?.(playerId, {
            type: 'notice',
            text: 'An organiser cleared your stuck battle.',
            level: 'info',
          });
          sendJson(res, 200, { ok: true, playerId, gymCleared, pvpCleared });
          return;
        }
        case '/api/admin/player/new-code': {
          const [newCode] = generateEventCodes(1, store.getAllEventCodes());
          const oldCode = rec.eventCode;
          store.reassignPlayerEventCode(playerId, oldCode, newCode, now);
          rec.eventCode = newCode;
          rec.tokenHash = hashToken(generateToken());
          audit(
            store,
            hooks,
            'player_new_code',
            `Issued new login code ${newCode} for ${rec.name}`,
            playerId
          );
          store.saveNow();
          hooks?.disconnectPlayer?.(playerId, 4001, 'Login code rotated by organiser');
          sendJson(res, 200, { ok: true, playerId, eventCode: newCode });
          return;
        }
        case '/api/admin/player/remove': {
          const name = rec.name;
          hooks?.gyms?.clearActiveTickets(playerId);
          hooks?.pvp?.cancelPlayerBattle(playerId, 'Opponent removed by organiser.');
          league?.removePlayer(playerId, 'organiser');
          store.deletePlayer(playerId);
          audit(store, hooks, 'player_remove', `Removed player ${name}`, playerId);
          store.saveNow();
          hooks?.disconnectPlayer?.(playerId, 4001, 'Removed by organiser');
          sendJson(res, 200, { ok: true, playerId });
          return;
        }
        default:
          sendJson(res, 404, { ok: false, error: 'not_found' });
          return;
      }
    });
    return true;
  }

  if (req.method === 'POST' && pathname.startsWith('/api/admin/event/')) {
    void readJsonBody(req, MAX_ADMIN_BODY_BYTES).then((parsed) => {
      if (!parsed.ok) {
        sendJson(res, parsed.status, { ok: false, error: parsed.error });
        return;
      }
      const body = parsed.data;
      const es = store.getEventState();
      const now = hooks?.now ? hooks.now() : Date.now();

      switch (pathname) {
        case '/api/admin/event/release': {
          es.released = true;
          es.releasedAt = es.releasedAt ?? now;
          let releasedCount = 0;
          for (const rec of store.getAllPlayers()) {
            if (rec.tutorialStep === TUTORIAL_STEP.WAITING) {
              rec.tutorialStep = TUTORIAL_STEP.DONE;
              if (!rec.modeExpiresAt) {
                rec.mode = 'gps';
                hooks?.onModeChanged?.(rec, 'gps', null);
              }
              releasedCount += 1;
              hooks?.sendToPlayer?.(rec.playerId, {
                type: 'tutorial_update',
                tutorialStep: rec.tutorialStep,
                released: true,
                lateJoiner: Boolean(rec.lateJoiner),
                safetyAgreed: Boolean(rec.safetyAgreedAt),
                rewardsClaimed: [...(rec.tutorialRewardsClaimed ?? [])],
                rewardApplied: null,
              });
            }
          }
          audit(store, hooks, 'event_release', `Released event (${releasedCount} waiting players moved to GPS)`);
          store.saveNow();
          emitConfigUpdate(store, hooks ?? { now: () => now });
          hooks?.broadcastAll?.({
            type: 'notice',
            text: 'The event has started! Enable location to begin exploring campus.',
            level: 'info',
          });
          sendJson(res, 200, { ok: true, released: true, releasedCount });
          return;
        }
        case '/api/admin/event/cutoff': {
          const rawCutoff = typeof body.qualificationCutoff === 'string' ? body.qualificationCutoff.trim() : '';
          if (!rawCutoff || !Number.isFinite(Date.parse(rawCutoff))) {
            sendJson(res, 400, {
              ok: false,
              code: 'invalid_cutoff',
              message: 'Valid ISO timestamp qualificationCutoff is required.',
            });
            return;
          }
          es.cutoffOverride = rawCutoff;
          if (hooks?.config) hooks.config.qualificationCutoff = rawCutoff;
          audit(store, hooks, 'event_cutoff', `Updated qualification cutoff to ${rawCutoff}`);
          store.saveNow();
          emitConfigUpdate(store, hooks ?? { now: () => now });
          hooks?.broadcastAll?.({
            type: 'notice',
            text: `Gym cutoff updated to ${rawCutoff}.`,
            level: 'info',
          });
          sendJson(res, 200, { ok: true, qualificationCutoff: rawCutoff });
          return;
        }
        case '/api/admin/event/notice': {
          const text = typeof body.text === 'string' ? body.text.trim() : '';
          const level =
            body.level === 'warn' || body.level === 'error' ? body.level : 'info';
          if (!text || text.length > 280) {
            sendJson(res, 400, { ok: false, code: 'invalid_notice', message: 'Notice text (1-280 chars) required.' });
            return;
          }
          audit(store, hooks, 'event_notice', `Broadcast [${level}]: ${text}`);
          store.saveNow();
          hooks?.broadcastAll?.({ type: 'notice', text, level });
          sendJson(res, 200, { ok: true, text, level });
          return;
        }
        case '/api/admin/event/gym-code': {
          const gymId = typeof body.gymId === 'string' ? body.gymId.trim() : '';
          const code = typeof body.code === 'string' ? body.code.trim().toUpperCase() : '';
          if (!gymId || !/^[A-Z0-9]{4,12}$/.test(code)) {
            sendJson(res, 400, {
              ok: false,
              code: 'invalid_gym_code',
              message: 'gymId and alphanumeric code (4-12 chars) are required.',
            });
            return;
          }
          const ok = hooks?.gyms ? hooks.gyms.setGymCode(gymId, code) : false;
          if (!ok) {
            sendJson(res, 400, { ok: false, code: 'gym_code_rejected', message: 'Unknown gym or duplicate code.' });
            return;
          }
          es.gymCodeOverrides = es.gymCodeOverrides ?? {};
          es.gymCodeOverrides[gymId] = code;
          const gym = hooks?.config?.gyms.find((g) => g.gymId === gymId);
          if (gym) gym.code = code;
          audit(store, hooks, 'event_gym_code', `Changed ${gymId} code to ${code}`, gymId);
          store.saveNow();
          sendJson(res, 200, { ok: true, gymId, code });
          return;
        }
        case '/api/admin/event/xp-multiplier': {
          const mult = Number(body.xpMultiplier);
          if (!Number.isFinite(mult) || mult < 1 || mult > 20) {
            sendJson(res, 400, {
              ok: false,
              code: 'invalid_xp_multiplier',
              message: 'xpMultiplier must be a number between 1 and 20.',
            });
            return;
          }
          const rounded = Math.round(mult);
          es.xpMultiplierOverride = rounded;
          if (hooks?.config) hooks.config.xpMultiplier = rounded;
          audit(store, hooks, 'event_xp_multiplier', `Set xpMultiplier=${rounded}`);
          store.saveNow();
          emitConfigUpdate(store, hooks ?? { now: () => now });
          sendJson(res, 200, { ok: true, xpMultiplier: rounded });
          return;
        }
        case '/api/admin/event/pause': {
          const paused = Boolean(body.paused);
          const reason =
            typeof body.reason === 'string' && body.reason.trim()
              ? body.reason.trim()
              : 'Paused by organiser';
          es.paused = paused;
          es.pauseReason = paused ? reason : null;
          if (paused) {
            hooks?.pvp?.pauseAllActiveMatches(now);
            league?.pause('organiser', reason);
          } else {
            hooks?.pvp?.resumeAllAdminPausedMatches(now);
            league?.resume('organiser');
          }
          audit(store, hooks, 'event_pause', paused ? `Paused event: ${reason}` : 'Resumed event');
          store.saveNow();
          emitConfigUpdate(store, hooks ?? { now: () => now });
          hooks?.broadcastAll?.({
            type: 'notice',
            text: paused ? `Event paused: ${reason}` : 'Event resumed!',
            level: paused ? 'warn' : 'info',
          });
          sendJson(res, 200, { ok: true, paused, reason: es.pauseReason });
          return;
        }
        default:
          sendJson(res, 404, { ok: false, error: 'not_found' });
          return;
      }
    });
    return true;
  }

  if (league && pathname.startsWith('/api/admin/league/')) {
    if (req.method === 'GET' && pathname === '/api/admin/league/players') {
      const players = Array.from(store.getAllPlayers()).map((p) => ({
        playerId: p.playerId,
        name: p.name,
        badges: p.badges.length,
        qualifiedAt: p.qualifiedAt,
      }));
      sendJson(res, 200, { ok: true, players });
      return true;
    }
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
      return true;
    }

    void readJsonBody(req, MAX_ADMIN_BODY_BYTES).then((parsed) => {
      const body = parsed.ok ? parsed.data : {};
      const actor = 'organiser';
      switch (pathname) {
        case '/api/admin/league/cutoff':
          audit(store, hooks, 'league_cutoff', 'Froze cutoff and opened check-in');
          sendLeagueResult(res, league.freezeCutoff(actor));
          return;
        case '/api/admin/league/add-next-best':
          audit(store, hooks, 'league_add_next_best', 'Added next-best player');
          sendLeagueResult(res, league.addNextBest(actor));
          return;
        case '/api/admin/league/add-late':
          if (typeof body.playerId !== 'string' || !body.playerId.trim()) {
            sendJson(res, 400, { ok: false, code: 'invalid_player', message: 'playerId is required.' });
            return;
          }
          audit(store, hooks, 'league_add_late', `Added late player ${body.playerId}`, body.playerId.trim());
          sendLeagueResult(res, league.addLatePlayer(body.playerId.trim(), actor));
          return;
        case '/api/admin/league/open-team-select':
          audit(store, hooks, 'league_open_team_select', 'Opened team lock');
          sendLeagueResult(res, league.openTeamSelect(actor));
          return;
        case '/api/admin/league/draw':
          audit(store, hooks, 'league_draw', 'Drew bracket');
          sendLeagueResult(res, league.drawBracket(actor));
          return;
        case '/api/admin/league/start-round':
          audit(store, hooks, 'league_start_round', 'Started round');
          sendLeagueResult(res, league.startRound(actor));
          return;
        case '/api/admin/league/match/winner':
          if (typeof body.matchId !== 'string' || typeof body.winnerId !== 'string') {
            sendJson(res, 400, { ok: false, code: 'invalid_args', message: 'matchId and winnerId are required.' });
            return;
          }
          audit(store, hooks, 'league_match_winner', `Override ${body.matchId} winner=${body.winnerId}`, body.winnerId);
          sendLeagueResult(res, league.setMatchWinner(body.matchId, body.winnerId, actor));
          return;
        case '/api/admin/league/match/restart':
          if (typeof body.matchId !== 'string') {
            sendJson(res, 400, { ok: false, code: 'invalid_args', message: 'matchId is required.' });
            return;
          }
          audit(store, hooks, 'league_match_restart', `Restarted match ${body.matchId}`);
          sendLeagueResult(res, league.restartMatch(body.matchId, actor));
          return;
        case '/api/admin/league/player/remove':
          if (typeof body.playerId !== 'string') {
            sendJson(res, 400, { ok: false, code: 'invalid_args', message: 'playerId is required.' });
            return;
          }
          audit(store, hooks, 'league_player_remove', `Removed ${body.playerId} from league`, body.playerId);
          sendLeagueResult(res, league.removePlayer(body.playerId, actor));
          return;
        case '/api/admin/league/pause':
          audit(store, hooks, 'league_pause', 'Paused league');
          sendLeagueResult(
            res,
            league.pause(actor, typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim() : 'Paused by organiser')
          );
          return;
        case '/api/admin/league/resume':
          audit(store, hooks, 'league_resume', 'Resumed league');
          sendLeagueResult(res, league.resume(actor));
          return;
        default:
          sendJson(res, 404, { ok: false, error: 'not_found' });
      }
    });
    return true;
  }

  sendJson(res, 404, { ok: false, error: 'not_found' });
  return true;
}
