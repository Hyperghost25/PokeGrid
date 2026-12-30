import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket, { WebSocketServer } from 'ws';

import type { FireRedDatabase } from '../client/src/data/fireredTypes.ts';
import { healTeam } from '../client/src/core/gameState.ts';
import {
  HEARTBEAT_INTERVAL_MS,
  HEARTBEAT_MAX_MISSED,
  MAX_MESSAGE_BYTES,
  NEARBY_PLAYER_RADIUS_TILES,
  PLAYERS_BROADCAST_INTERVAL_MS,
  type EventConfig,
  type NearbyPlayer,
  type ServerMessage,
} from '../shared/protocol.ts';
import {
  JoinRateLimiter,
  authenticatePlayer,
  joinWithEventCode,
  toPublicRecord,
} from './auth.ts';
import { GymManager } from './gyms.ts';
import { LeagueManager } from './league.ts';
import { handleOrganiserRequest } from './organiser.ts';
import { PvpManager } from './pvp.ts';
import { JsonStore } from './store.ts';
import {
  buildMoveLegalityIndex,
  validateClientMessage,
  validateSaveState,
} from './validate.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DEFAULT_PORT = Number(process.env.PORT || process.env.GAME_PORT || 5177);
const DEFAULT_DIST_DIR = path.join(ROOT, 'client', 'dist');
const DEFAULT_WORLD_PATH = path.join(ROOT, 'client', 'public', 'world.json');
const DEFAULT_CONFIG_PATH = path.join(ROOT, 'shared', 'eventConfig.json');
const DEFAULT_DB_PATH = path.join(ROOT, 'client', 'public', 'data', 'firered_db.json');
const DEFAULT_STORE_PATH = path.join(__dirname, 'data', 'store.json');
const DEFAULT_BACKUP_DIR = path.join(__dirname, 'data', 'backups');
const MAX_JOIN_BODY_BYTES = 4096;

export interface WorldSlice {
  width: number;
  height: number;
  playerStart: [number, number];
  grid: number[];
  collision: number[];
}

export interface PokeGridServerOptions {
  distDir?: string;
  world?: WorldSlice;
  worldPath?: string;
  config?: EventConfig;
  configPath?: string;
  db?: FireRedDatabase;
  dbPath?: string;
  storePath?: string;
  backupDir?: string;
  backupIntervalMs?: number;
  heartbeatIntervalMs?: number;
  playersBroadcastIntervalMs?: number;
  now?: () => number;
}

interface ClientConn {
  ws: WebSocket;
  playerId: string | null;
  missedPongs: number;
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.ttf': 'font/ttf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
};

function loadJsonFile<T>(filePath: string): T {
  return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
}

function sendMsg(ws: WebSocket, msg: ServerMessage): void {
  if (ws.readyState !== WebSocket.OPEN) return;
  try {
    ws.send(JSON.stringify(msg));
  } catch {
    // Ignore transient send errors on closing sockets
  }
}

function readJsonBody(req: http.IncomingMessage, maxBytes: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy();
        reject(new Error('payload_too_large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(new Error('invalid_json'));
      }
    });
    req.on('error', reject);
  });
}

function serveStaticFile(distDir: string, reqPath: string, res: http.ServerResponse): void {
  const resolvedRoot = path.resolve(distDir);
  const safePath = reqPath === '/' ? 'index.html' : reqPath.replace(/^\/+/, '');
  let target = path.resolve(resolvedRoot, safePath);
  if (!target.startsWith(resolvedRoot + path.sep) && target !== resolvedRoot) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
    // SPA fallback for extensionless paths
    if (!path.extname(safePath)) {
      target = path.join(resolvedRoot, 'index.html');
    }
  }

  if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }

  const ext = path.extname(target).toLowerCase();
  const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': contentType });
  fs.createReadStream(target).pipe(res);
}

export interface PokeGridServerInstance {
  server: http.Server;
  wss: WebSocketServer;
  store: JsonStore;
  close: () => Promise<void>;
}

export function createPokeGridServer(options: PokeGridServerOptions = {}): PokeGridServerInstance {
  const distDir = options.distDir ?? DEFAULT_DIST_DIR;
  const config = options.config ?? loadJsonFile<EventConfig>(options.configPath ?? DEFAULT_CONFIG_PATH);
  const world = options.world ?? loadJsonFile<WorldSlice>(options.worldPath ?? DEFAULT_WORLD_PATH);
  const db = options.db ?? loadJsonFile<FireRedDatabase>(options.dbPath ?? DEFAULT_DB_PATH);
  const legalMoves = buildMoveLegalityIndex(db);
  const rateLimiter = new JoinRateLimiter({
    perIp: config.joinRateLimitPerIp ?? 5,
    perCode: config.joinRateLimitPerCode ?? 5,
    windowMs: config.joinRateLimitWindowMs ?? 60_000,
  });

  const store = new JsonStore({
    filePath: options.storePath ?? DEFAULT_STORE_PATH,
    backupDir: options.backupDir ?? DEFAULT_BACKUP_DIR,
    backupIntervalMs: options.backupIntervalMs,
  });
  store.load();
  store.startBackupLoop();

  const nowFn = options.now ?? (() => Date.now());
  const pvp = new PvpManager();
  const league = new LeagueManager();
  const gyms = new GymManager({
    config,
    db,
    now: nowFn,
    isInPvp: (playerId) => pvp.getActiveMatchId(playerId) !== null,
  });

  const clients = new Map<string, ClientConn>();
  const allConns = new Set<ClientConn>();
  let droppedMessages = 0;

  const startPos = () => ({
    row: world.playerStart[0],
    col: world.playerStart[1],
    facing: 'down' as const,
  });

  const isWalkable = (row: number, col: number): boolean => {
    if (row < 0 || row >= world.height || col < 0 || col >= world.width) return false;
    return world.collision[row * world.width + col] === 0;
  };

  const disconnectPlayerSession = (playerId: string, code: number, reason: string): void => {
    const prev = clients.get(playerId);
    if (!prev) return;
    clients.delete(playerId);
    prev.playerId = null;
    try {
      prev.ws.close(code, reason);
    } catch {
      prev.ws.terminate();
    }
  };

  const handleJoin = async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
    let body: unknown;
    try {
      body = await readJsonBody(req, MAX_JOIN_BODY_BYTES);
    } catch (err) {
      const code = err instanceof Error && err.message === 'payload_too_large' ? 413 : 400;
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'invalid_body', message: 'Invalid JSON request body.' }));
      return;
    }
    const obj = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
    const ip = req.socket.remoteAddress || 'unknown';
    const result = joinWithEventCode(store, rateLimiter, ip, obj.eventCode, obj.name, startPos());

    if (!result.ok) {
      const headers: Record<string, string> = { 'Content-Type': 'application/json; charset=utf-8' };
      if (result.status === 429 && result.retryAfterSec) {
        headers['Retry-After'] = String(result.retryAfterSec);
      }
      res.writeHead(result.status, headers);
      res.end(
        JSON.stringify({
          ok: false,
          error: result.code,
          message: result.message,
          ...(result.retryAfterSec ? { retryAfterSec: result.retryAfterSec } : {}),
        })
      );
      return;
    }

    if (result.recovered) {
      disconnectPlayerSession(result.playerId, 4001, 'Session recovered on another device');
    }

    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(
      JSON.stringify({
        ok: true,
        playerId: result.playerId,
        token: result.token,
        name: result.name,
        recovered: result.recovered,
      })
    );
  };

  const server = http.createServer((req, res) => {
    try {
      const reqUrl = new URL(req.url ?? '/', 'http://localhost');
      const pathname = reqUrl.pathname;

      if (pathname === '/api/health') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(
          JSON.stringify({
            ok: true,
            playersOnline: clients.size,
            savedPlayers: store.playerCount(),
            droppedMessages,
            rejectedSaves: store.getRejectedSaves().length,
            serverNow: Date.now(),
          })
        );
        return;
      }

      if (pathname === '/api/join' && req.method === 'POST') {
        void handleJoin(req, res).catch((err) => {
          console.error('[PokeGrid Server] /api/join error:', err);
          if (!res.headersSent) {
            res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
          }
          res.end(JSON.stringify({ ok: false, error: 'internal_error', message: 'Internal server error' }));
        });
        return;
      }

      if (handleOrganiserRequest(req, res, store)) return;

      if (pathname.startsWith('/api/')) {
        res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'Not found' }));
        return;
      }

      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Method not allowed');
        return;
      }

      serveStaticFile(distDir, pathname, res);
    } catch (err) {
      console.error('[PokeGrid Server] HTTP handler error:', err);
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      }
      res.end(JSON.stringify({ ok: false, error: 'Internal server error' }));
    }
  });

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_MESSAGE_BYTES,
  });

  server.on('upgrade', (req, socket, head) => {
    let pathname = '/';
    try {
      pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
    } catch {
      socket.destroy();
      return;
    }
    if (pathname !== '/ws') {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  });

  const handleMessage = (conn: ClientConn, raw: WebSocket.RawData): void => {
    const validated = validateClientMessage(raw);
    if (!validated.ok) {
      droppedMessages += 1;
      return;
    }
    const msg = validated.msg;

    if (msg.type === 'auth') {
      const auth = authenticatePlayer(store, msg.playerId, msg.token);
      if (!auth.ok) {
        sendMsg(conn.ws, { type: 'error', code: auth.code, message: auth.message });
        return;
      }

      const prev = clients.get(auth.record.playerId);
      if (prev && prev !== conn) {
        prev.playerId = null;
        prev.ws.close(4000, 'Replaced by newer session');
      }
      conn.playerId = auth.record.playerId;
      clients.set(auth.record.playerId, conn);

      sendMsg(conn.ws, {
        type: 'auth_ok',
        record: toPublicRecord(auth.record),
        config,
        serverNow: Date.now(),
        activeMatchId: pvp.getActiveMatchId(auth.record.playerId),
      });
      return;
    }

    if (!conn.playerId) {
      droppedMessages += 1;
      sendMsg(conn.ws, { type: 'error', code: 'unauthenticated', message: 'Authenticate first.' });
      return;
    }

    const rec = store.getPlayer(conn.playerId);
    if (!rec) {
      droppedMessages += 1;
      return;
    }

    switch (msg.type) {
      case 'sync_state': {
        if (msg.version !== rec.saveVersion + 1) {
          sendMsg(conn.ws, {
            type: 'save_conflict',
            version: rec.saveVersion,
            state: rec.state,
          });
          return;
        }

        const check = validateSaveState(msg.state, rec.state, rec.badges, config, db, legalMoves);
        if (!check.ok) {
          store.recordRejectedSave({
            at: Date.now(),
            playerId: rec.playerId,
            name: rec.name,
            version: msg.version,
            reason: check.reason,
          });
          store.scheduleSave();
          console.warn(
            `[PokeGrid Server] Rejected save for ${rec.name} (${rec.playerId}) v${msg.version}: ${check.reason}`
          );
          sendMsg(conn.ws, {
            type: 'error',
            code: 'save_rejected',
            message: check.message,
          });
          return;
        }

        rec.state = check.sanitizedState;
        rec.saveVersion = msg.version;
        rec.lastSeen = Date.now();
        store.scheduleSave();
        sendMsg(conn.ws, { type: 'save_ok', version: rec.saveVersion });
        return;
      }
      case 'step': {
        if (rec.mode !== 'manual') {
          sendMsg(conn.ws, {
            type: 'error',
            code: 'invalid_mode',
            message: 'Manual steps are disabled in GPS mode.',
          });
          return;
        }
        if (!isWalkable(msg.row, msg.col)) {
          sendMsg(conn.ws, {
            type: 'error',
            code: 'invalid_step',
            message: 'Target tile is out of bounds or blocked.',
          });
          return;
        }
        rec.pos = { row: msg.row, col: msg.col, facing: msg.facing };
        rec.lastSeen = Date.now();
        store.scheduleSave();
        return;
      }
      case 'pvp_challenge':
      case 'pvp_reply':
      case 'pvp_action':
      case 'pvp_switch':
        sendMsg(conn.ws, pvp.notImplemented());
        return;
      case 'league_checkin':
      case 'league_team':
        sendMsg(conn.ws, league.notImplemented());
        return;
      case 'gym_enter': {
        const res = gyms.enterGym(rec, msg.code, nowFn());
        sendMsg(conn.ws, res.msg);
        return;
      }
      case 'gym_result': {
        const res = gyms.submitResult(rec, msg.ticketId, msg.won, nowFn());
        if (res.ok && res.changed) {
          rec.lastSeen = nowFn();
          store.scheduleSave();
        }
        sendMsg(conn.ws, res.msg);
        return;
      }
      case 'heal_at_centre': {
        if (!conn.playerId) {
          sendMsg(conn.ws, { type: 'error', code: 'auth_required', message: 'Authenticate first.' });
          return;
        }
        const rec = store.getPlayer(conn.playerId);
        if (!rec) {
          sendMsg(conn.ws, { type: 'error', code: 'unknown_player', message: 'Player not found.' });
          return;
        }
        const targetPotions = config.startPotions ?? 5;
        const targetPokeBalls = config.startBalls ?? 15;
        const targetGreatBalls = config.greatBallRefill ?? 5;
        const greatBallBadgeCount = config.greatBallBadgeCount ?? 2;
        const unlockedGreatBalls = rec.badges.length >= greatBallBadgeCount;
        if (rec.state) {
          healTeam(rec.state.party, true);
          const curPotions = rec.state.bag.items.potion ?? 0;
          if (curPotions < targetPotions) {
            rec.state.bag.items.potion = targetPotions;
          }
          const curPokeBalls = rec.state.bag.capsules.poke_ball ?? 0;
          if (curPokeBalls < targetPokeBalls) {
            rec.state.bag.capsules.poke_ball = targetPokeBalls;
          }
          if (unlockedGreatBalls) {
            const curGreatBalls = rec.state.bag.capsules.great_ball ?? 0;
            if (curGreatBalls < targetGreatBalls) {
              rec.state.bag.capsules.great_ball = targetGreatBalls;
            }
          }
          rec.saveVersion += 1;
          store.scheduleSave();
          sendMsg(conn.ws, { type: 'save_ok', version: rec.saveVersion });
        }
        sendMsg(conn.ws, {
          type: 'notice',
          text: unlockedGreatBalls
            ? `Team healed! Refilled Poké Balls (${targetPokeBalls}), Great Balls (${targetGreatBalls}) & Potions (${targetPotions}).`
            : `Team healed! Refilled Poké Balls (${targetPokeBalls}) & Potions (${targetPotions}).`,
          level: 'info',
        });
        return;
      }
      case 'position':
        sendMsg(conn.ws, {
          type: 'error',
          code: 'not_implemented',
          message: `Message '${msg.type}' is not implemented in Step 3.`,
        });
        return;
    }
  };

  wss.on('connection', (ws) => {
    const conn: ClientConn = { ws, playerId: null, missedPongs: 0 };
    allConns.add(conn);

    ws.on('pong', () => {
      conn.missedPongs = 0;
    });

    ws.on('message', (data) => {
      try {
        handleMessage(conn, data);
      } catch (err) {
        droppedMessages += 1;
        console.error('[PokeGrid Server] WS handler error:', err);
      }
    });

    ws.on('error', () => {
      // Prevent unhandled socket errors from stopping the process
    });

    ws.on('close', () => {
      allConns.delete(conn);
      if (conn.playerId && clients.get(conn.playerId) === conn) {
        clients.delete(conn.playerId);
      }
    });
  });

  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? HEARTBEAT_INTERVAL_MS;
  const heartbeatTimer = setInterval(() => {
    for (const conn of allConns) {
      if (conn.missedPongs >= HEARTBEAT_MAX_MISSED) {
        conn.ws.terminate();
        continue;
      }
      conn.missedPongs += 1;
      try {
        conn.ws.ping();
      } catch {
        conn.ws.terminate();
      }
    }
  }, heartbeatIntervalMs);
  heartbeatTimer.unref?.();

  const playersBroadcastIntervalMs = options.playersBroadcastIntervalMs ?? PLAYERS_BROADCAST_INTERVAL_MS;
  const broadcastTimer = setInterval(() => {
    if (clients.size < 2) return;
    const online = Array.from(clients.entries())
      .map(([playerId, conn]) => ({ conn, rec: store.getPlayer(playerId) }))
      .filter((entry): entry is { conn: ClientConn; rec: NonNullable<typeof entry.rec> } => Boolean(entry.rec));

    for (let i = 0; i < online.length; i++) {
      const me = online[i];
      const nearby: NearbyPlayer[] = [];
      for (let j = 0; j < online.length; j++) {
        if (i === j) continue;
        const other = online[j].rec;
        const dr = Math.abs(other.pos.row - me.rec.pos.row);
        const dc = Math.abs(other.pos.col - me.rec.pos.col);
        if (Math.max(dr, dc) <= NEARBY_PLAYER_RADIUS_TILES) {
          nearby.push({
            playerId: other.playerId,
            name: other.name,
            row: other.pos.row,
            col: other.pos.col,
            facing: other.pos.facing,
            profile: {
              archetype: other.profile.archetype,
              gender: other.profile.gender,
              hairId: other.profile.hairId,
              headgearId: other.profile.headgearId,
              ramps: other.profile.ramps,
            },
          });
        }
      }
      sendMsg(me.conn.ws, { type: 'players', players: nearby });
    }
  }, playersBroadcastIntervalMs);
  broadcastTimer.unref?.();

  const close = async (): Promise<void> => {
    clearInterval(heartbeatTimer);
    clearInterval(broadcastTimer);
    for (const conn of allConns) {
      conn.ws.terminate();
    }
    await new Promise<void>((resolve) => wss.close(() => resolve()));
    store.stop(true);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };

  return { server, wss, store, close };
}

export function startCliServer(options: PokeGridServerOptions & { port?: number } = {}): PokeGridServerInstance {
  const port = options.port ?? DEFAULT_PORT;
  const instance = createPokeGridServer(options);

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[PokeGrid Server] Received ${signal}; flushing store and shutting down...`);
    void instance
      .close()
      .then(() => process.exit(0))
      .catch((err) => {
        console.error('[PokeGrid Server] Error during shutdown:', err);
        process.exit(1);
      });
  };
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));

  instance.server.listen(port, '0.0.0.0', () => {
    const addr = instance.server.address();
    const listeningPort = typeof addr === 'object' && addr ? addr.port : port;
    console.log(`[PokeGrid Server] HTTP + /api + /ws listening on http://0.0.0.0:${listeningPort}`);
  });

  return instance;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  startCliServer();
}
