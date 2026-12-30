import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import WebSocket, { WebSocketServer } from 'ws';

import type { FireRedDatabase } from '../client/src/data/fireredTypes.ts';
import { healTeam } from '../client/src/core/gameState.ts';
import { findNearestWalkable } from '../client/src/core/overworld.ts';
import { TUTORIAL_STEP, isInsideTutorialArea } from '../client/src/core/onboarding.ts';
import { getOutOfBoundsInfo, latLonToGrid, SpeedLockTracker } from '../client/src/gps.ts';
import zonesRaw from '../shared/zones.json' with { type: 'json' };
import type { GpsMeta, WorldData } from '../client/src/types.ts';
import {
  HEARTBEAT_INTERVAL_MS,
  HEARTBEAT_MAX_MISSED,
  MAX_MESSAGE_BYTES,
  NEARBY_PLAYER_RADIUS_TILES,
  PLAYERS_BROADCAST_INTERVAL_MS,
  type EventConfig,
  type NearbyPlayer,
  type ServerMessage,
  type TutorialRewardApplied,
} from '../shared/protocol.ts';
import {
  JoinRateLimiter,
  authenticatePlayer,
  joinWithEventCode,
  toPublicRecord,
} from './auth.ts';
import { GymManager } from './gyms.ts';
import { formatStandingsCsv, LeagueManager } from './league.ts';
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
  gps?: GpsMeta;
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
  pvpTickIntervalMs?: number;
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

const COMPRESSIBLE_EXTS = new Set([
  '.html',
  '.js',
  '.mjs',
  '.css',
  '.json',
  '.wasm',
  '.svg',
  '.ttf',
  '.csv',
]);

const LONG_CACHE_EXTS = new Set([
  '.wasm',
  '.png',
  '.jpg',
  '.jpeg',
  '.svg',
  '.ico',
  '.webp',
  '.ttf',
  '.woff',
  '.woff2',
  '.mp3',
  '.wav',
  '.ogg',
]);

const MAX_COMPRESSED_CACHE_ENTRIES = 128;
const compressedAssetCache = new Map<string, Buffer>();

function pickCompressionEncoding(req: http.IncomingMessage): 'br' | 'gzip' | null {
  const raw = req.headers['accept-encoding'];
  const header = Array.isArray(raw) ? raw.join(',') : (raw ?? '');
  if (/\bbr\b/i.test(header)) return 'br';
  if (/\bgzip\b/i.test(header)) return 'gzip';
  return null;
}

function compressBuffer(data: Uint8Array, encoding: 'br' | 'gzip'): Buffer {
  if (encoding === 'br') {
    return zlib.brotliCompressSync(data, {
      params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 },
    });
  }
  return zlib.gzipSync(data, { level: 6 });
}

function cacheCompressed(key: string, buf: Buffer): void {
  if (compressedAssetCache.size >= MAX_COMPRESSED_CACHE_ENTRIES) {
    const oldestKey = compressedAssetCache.keys().next().value;
    if (oldestKey) compressedAssetCache.delete(oldestKey);
  }
  compressedAssetCache.set(key, buf);
}

function serveStaticFile(
  distDir: string,
  reqPath: string,
  req: http.IncomingMessage,
  res: http.ServerResponse
): void {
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

  let stat: fs.Stats;
  try {
    stat = fs.statSync(target);
    if (!stat.isFile()) throw new Error('not_file');
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }

  const ext = path.extname(target).toLowerCase();
  const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
  const cacheControl =
    safePath.endsWith('sw.js') || ext === '.html'
      ? 'no-cache'
      : safePath.startsWith('assets/') && /-[A-Za-z0-9_-]{8,}\.(js|css)$/.test(safePath)
        ? 'public, max-age=31536000, immutable'
        : LONG_CACHE_EXTS.has(ext)
          ? 'public, max-age=2592000'
          : 'public, max-age=3600';

  const etag = `"${stat.size}-${Math.trunc(stat.mtimeMs)}"`;
  const headers: http.OutgoingHttpHeaders = {
    'Content-Type': contentType,
    'Cache-Control': cacheControl,
    ETag: etag,
    'X-Content-Type-Options': 'nosniff',
  };

  const compressible = COMPRESSIBLE_EXTS.has(ext) && stat.size >= 256;
  const encoding = compressible ? pickCompressionEncoding(req) : null;
  if (compressible) {
    headers.Vary = 'Accept-Encoding';
  }

  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, headers);
    res.end();
    return;
  }

  if (encoding) {
    const cacheKey = `${target}:${stat.mtimeMs}:${stat.size}:${encoding}`;
    let payload = compressedAssetCache.get(cacheKey);
    if (!payload) {
      payload = compressBuffer(fs.readFileSync(target), encoding);
      cacheCompressed(cacheKey, payload);
    }
    headers['Content-Encoding'] = encoding;
    headers['Content-Length'] = payload.length;
    res.writeHead(200, headers);
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    res.end(payload);
    return;
  }

  headers['Content-Length'] = stat.size;
  res.writeHead(200, headers);
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  fs.createReadStream(target).pipe(res);
}

function buildAssetManifest(distDir: string): string[] {
  const urls = new Set<string>(['/', '/world.json', '/data/firered_db.json', '/wasm/firered.wasm']);
  const root = fs.existsSync(distDir) ? distDir : path.join(ROOT, 'client', 'public');
  const addDirFiles = (relDir: string, exts: ReadonlySet<string>, exclude?: ReadonlySet<string>) => {
    const abs = path.join(root, relDir);
    if (!fs.existsSync(abs)) return;
    for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      if (exclude?.has(entry.name)) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (exts.has(ext)) {
        urls.add(`/${relDir}/${entry.name}`.replace(/\/+/g, '/'));
      }
    }
  };
  const imgExts = new Set(['.png', '.jpg', '.svg', '.webp']);
  const bundleExts = new Set(['.js', '.css']);
  const fontExts = new Set(['.ttf', '.woff', '.woff2']);

  addDirFiles('assets', new Set([...imgExts, ...bundleExts]), new Set(['real_satellite_overlay.png']));
  addDirFiles('assets/fonts', fontExts);
  addDirFiles('assets/ui', imgExts);
  addDirFiles('assets/ui/v2', imgExts);
  addDirFiles('assets/ui/balls', imgExts);
  addDirFiles('assets/ui/npcs', imgExts);

  // Include starter + campus zone species front/icon sprites (fast on venue Wi-Fi)
  const species = new Set<string>(['bulbasaur', 'charmander', 'squirtle', 'pikachu', 'pidgey', 'rattata']);
  const zones = zonesRaw as { default?: { entries?: Array<{ species: string }> }; zones?: Array<{ entries?: Array<{ species: string }> }> };
  for (const e of zones.default?.entries ?? []) species.add(e.species);
  for (const z of zones.zones ?? []) {
    for (const e of z.entries ?? []) species.add(e.species);
  }
  const pokeDir = path.join(root, 'assets', 'ui', 'pokemon');
  if (fs.existsSync(pokeDir)) {
    for (const slug of species) {
      for (const suffix of ['_front.png', '_icon.png', '_icon_sheet.png']) {
        const fname = `${slug}${suffix}`;
        if (fs.existsSync(path.join(pokeDir, fname))) {
          urls.add(`/assets/ui/pokemon/${fname}`);
        }
      }
    }
  }
  return Array.from(urls);
}

export interface PokeGridServerInstance {
  server: http.Server;
  wss: WebSocketServer;
  store: JsonStore;
  close: () => Promise<void>;
}

export function createPokeGridServer(options: PokeGridServerOptions = {}): PokeGridServerInstance {
  const distDir = options.distDir ?? DEFAULT_DIST_DIR;
  const worldPath = options.worldPath ?? (options.world ? undefined : DEFAULT_WORLD_PATH);
  const config = options.config ?? loadJsonFile<EventConfig>(options.configPath ?? DEFAULT_CONFIG_PATH);
  let world = options.world ?? loadJsonFile<WorldSlice>(options.worldPath ?? DEFAULT_WORLD_PATH);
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

  // Reapply persisted organiser overrides to live config
  const savedEventState = store.getEventState();
  if (typeof savedEventState.xpMultiplierOverride === 'number' && savedEventState.xpMultiplierOverride >= 1) {
    config.xpMultiplier = savedEventState.xpMultiplierOverride;
  }
  if (typeof savedEventState.cutoffOverride === 'string' && Number.isFinite(Date.parse(savedEventState.cutoffOverride))) {
    config.qualificationCutoff = savedEventState.cutoffOverride;
  }
  if (savedEventState.gymCodeOverrides) {
    for (const gym of config.gyms) {
      const ov = savedEventState.gymCodeOverrides[gym.gymId];
      if (ov) gym.code = ov;
    }
  }

  const nowFn = options.now ?? (() => Date.now());
  const clients = new Map<string, ClientConn>();
  const allConns = new Set<ClientConn>();
  let droppedMessages = 0;
  const errorTimestamps: number[] = [];
  const recordError = () => {
    const t = nowFn();
    errorTimestamps.push(t);
    const cutoff = t - 60_000;
    while (errorTimestamps.length > 0 && errorTimestamps[0] < cutoff) {
      errorTimestamps.shift();
    }
  };
  const getErrorsPerMinute = () => {
    const cutoff = nowFn() - 60_000;
    while (errorTimestamps.length > 0 && errorTimestamps[0] < cutoff) {
      errorTimestamps.shift();
    }
    return errorTimestamps.length;
  };
  const assetManifest = buildAssetManifest(distDir);
  const broadcastAll = (msg: ServerMessage) => {
    for (const conn of clients.values()) {
      sendMsg(conn.ws, msg);
    }
  };

  let gyms!: GymManager;
  let league!: LeagueManager;
  const pvp = new PvpManager({
    db,
    config,
    store,
    now: nowFn,
    sendToPlayer: (playerId, msg) => {
      const target = clients.get(playerId);
      if (target) sendMsg(target.ws, msg);
    },
    isPlayerOnline: (playerId) => {
      const target = clients.get(playerId);
      return Boolean(target && target.ws.readyState === WebSocket.OPEN);
    },
    isInGym: (playerId) => gyms.hasActiveTicket(playerId, nowFn()),
    getPlayerRecord: (playerId) => store.getPlayer(playerId),
    onLeagueMatchEvent: (leagueMatchId, event, payload) => {
      league.handlePvpMatchEvent(leagueMatchId, event, payload);
    },
  });
  league = new LeagueManager({
    db,
    config,
    store,
    pvp,
    now: nowFn,
    sendToPlayer: (playerId, msg) => {
      const target = clients.get(playerId);
      if (target) sendMsg(target.ws, msg);
    },
    isPlayerOnline: (playerId) => {
      const target = clients.get(playerId);
      return Boolean(target && target.ws.readyState === WebSocket.OPEN);
    },
  });
  gyms = new GymManager({
    config,
    db,
    now: nowFn,
    isInPvp: (playerId) => pvp.getActiveMatchId(playerId) !== null,
  });

  const startPos = () => ({
    row: world.playerStart[0],
    col: world.playerStart[1],
    facing: 'down' as const,
  });

  const isWalkable = (row: number, col: number): boolean => {
    if (row < 0 || row >= world.height || col < 0 || col >= world.width) return false;
    return world.collision[row * world.width + col] === 0;
  };

  const speedTrackers = new Map<string, SpeedLockTracker>();
  const getSpeedTracker = (playerId: string): SpeedLockTracker => {
    let tracker = speedTrackers.get(playerId);
    if (!tracker) {
      tracker = new SpeedLockTracker(config.speedLockKmh ?? 12, 15_000);
      speedTrackers.set(playerId, tracker);
    }
    return tracker;
  };

  const sendModeUpdate = (
    playerId: string,
    mode: 'manual' | 'gps',
    expiresAt: number | null,
    reason?: string
  ): void => {
    const target = clients.get(playerId);
    if (target) {
      sendMsg(target.ws, {
        type: 'mode_update',
        mode,
        expiresAt,
        ...(reason ? { reason } : {}),
      });
    }
  };

  let expireManualModes!: (now: number) => void;
  expireManualModes = (now: number): void => {
    for (const rec of store.getAllPlayers()) {
      if (rec.mode === 'manual' && typeof rec.modeExpiresAt === 'number' && now >= rec.modeExpiresAt) {
        rec.mode = 'gps';
        rec.modeExpiresAt = null;
        store.scheduleSave();
        sendModeUpdate(rec.playerId, 'gps', null, 'manual_expired');
      }
    }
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
    const lateJoiner = store.getEventState().released;
    const result = joinWithEventCode(store, rateLimiter, ip, obj.eventCode, obj.name, startPos(), {
      lateJoiner,
      tutorialStep: TUTORIAL_STEP.LOOK_AND_STARTER,
    });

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

      if (pathname === '/world.json' && (req.method === 'GET' || req.method === 'HEAD')) {
        const rawJson = Buffer.from(JSON.stringify(world), 'utf8');
        const encoding = rawJson.length >= 256 ? pickCompressionEncoding(req) : null;
        const headers: http.OutgoingHttpHeaders = {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          Vary: 'Accept-Encoding',
        };
        const body = encoding ? compressBuffer(rawJson, encoding) : rawJson;
        if (encoding) headers['Content-Encoding'] = encoding;
        headers['Content-Length'] = body.length;
        res.writeHead(200, headers);
        res.end(req.method === 'HEAD' ? undefined : body);
        return;
      }

      if (pathname === '/api/asset-manifest' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true, assets: assetManifest }));
        return;
      }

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

      if (pathname === '/api/league' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(league.getPublicSnapshot()));
        return;
      }

      if (pathname === '/api/league/standings.csv' && req.method === 'GET') {
        const csv = formatStandingsCsv(league.getPublicSnapshot());
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="league-standings.csv"',
        });
        res.end(csv);
        return;
      }

      if (pathname === '/api/league/stream' && req.method === 'GET') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
        });
        const writeSnap = (snap: ReturnType<LeagueManager['getPublicSnapshot']>) => {
          try {
            res.write(`data: ${JSON.stringify(snap)}\n\n`);
          } catch {
            // Stream closed
          }
        };
        writeSnap(league.getPublicSnapshot());
        const unsubscribe = league.subscribe(writeSnap);
        const keepAlive = setInterval(() => {
          try {
            res.write(': ping\n\n');
          } catch {
            // Stream closed
          }
        }, 15_000);
        keepAlive.unref?.();
        req.on('close', () => {
          clearInterval(keepAlive);
          unsubscribe();
        });
        return;
      }

      if (
        handleOrganiserRequest(req, res, store, league, {
          now: nowFn,
          config,
          world: world as unknown as Record<string, unknown> & WorldSlice,
          worldPath,
          distDir,
          gyms,
          pvp,
          isPlayerOnline: (playerId) => {
            const target = clients.get(playerId);
            return Boolean(target && target.ws.readyState === WebSocket.OPEN);
          },
          getOnlineCount: () => clients.size,
          getErrorsPerMinute,
          sendToPlayer: (playerId, msg) => {
            const target = clients.get(playerId);
            if (target) sendMsg(target.ws, msg);
          },
          broadcastAll,
          disconnectPlayer: disconnectPlayerSession,
          onModeChanged: (rec, mode, expiresAt) => {
            sendModeUpdate(rec.playerId, mode, expiresAt, 'admin_grant');
          },
          onWorldSaved: (nextWorld) => {
            world = nextWorld as unknown as WorldSlice;
          },
        })
      ) {
        return;
      }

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

      serveStaticFile(distDir, pathname, req, res);
    } catch (err) {
      recordError();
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
      recordError();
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

      const es = store.getEventState();
      sendMsg(conn.ws, {
        type: 'auth_ok',
        record: toPublicRecord(auth.record),
        config,
        serverNow: nowFn(),
        activeMatchId: pvp.getActiveMatchId(auth.record.playerId),
        ...(auth.record.eventCode ? { playerEventCode: auth.record.eventCode } : {}),
        eventReleased: es.released,
        eventPaused: es.paused,
        eventPauseReason: es.pauseReason,
      });
      pvp.handleReconnect(auth.record.playerId);
      league.sendUpdateTo(auth.record.playerId);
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
          recordError();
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
        if (check.sanitizedState.trainerProfile) {
          const tp = check.sanitizedState.trainerProfile;
          rec.profile = {
            ...rec.profile,
            ...tp,
            name: rec.name,
          };
        }
        rec.saveVersion = msg.version;
        rec.lastSeen = Date.now();
        store.scheduleSave();
        sendMsg(conn.ws, { type: 'save_ok', version: rec.saveVersion });
        return;
      }
      case 'step': {
        expireManualModes(nowFn());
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
        if (rec.tutorialStep === TUTORIAL_STEP.INDOOR_WALK) {
          const radius = config.tutorialAreaRadius ?? 4;
          if (!isInsideTutorialArea(msg.row, msg.col, world.playerStart, radius)) {
            sendMsg(conn.ws, {
              type: 'error',
              code: 'tutorial_bounds',
              message: 'Stay inside the indoor tutorial area until onboarding is complete.',
            });
            return;
          }
        }
        rec.pos = { row: msg.row, col: msg.col, facing: msg.facing };
        rec.lastSeen = Date.now();
        store.scheduleSave();
        return;
      }
      case 'tutorial_action': {
        const es = store.getEventState();
        const now = nowFn();
        rec.tutorialRewardsClaimed = rec.tutorialRewardsClaimed ?? [];
        let rewardApplied: TutorialRewardApplied | null = null;
        let stateUpdated = false;

        const claimRewardOnce = (key: string, pokeBalls = 0, potions = 0) => {
          if (rec.tutorialRewardsClaimed!.includes(key)) return;
          rec.tutorialRewardsClaimed!.push(key);
          rewardApplied = { key, ...(pokeBalls ? { pokeBalls } : {}), ...(potions ? { potions } : {}) };
          if (rec.state) {
            if (pokeBalls > 0) {
              rec.state.bag.capsules.poke_ball = (rec.state.bag.capsules.poke_ball ?? 0) + pokeBalls;
            }
            if (potions > 0) {
              rec.state.bag.items.potion = (rec.state.bag.items.potion ?? 0) + potions;
            }
            rec.saveVersion += 1;
            stateUpdated = true;
          }
        };

        switch (msg.action) {
          case 'pick_starter':
            if (rec.tutorialStep === TUTORIAL_STEP.LOOK_AND_STARTER) {
              rec.tutorialStep = TUTORIAL_STEP.INDOOR_WALK;
            }
            break;
          case 'complete_walk':
            if (rec.tutorialStep === TUTORIAL_STEP.INDOOR_WALK) {
              rec.tutorialStep = TUTORIAL_STEP.GUARANTEED_CATCH;
            }
            if (rec.tutorialStep >= TUTORIAL_STEP.GUARANTEED_CATCH) {
              claimRewardOnce('movement_bonus', config.tutorialMoveBonusBalls ?? 2, 0);
            }
            break;
          case 'complete_catch':
            if (rec.tutorialStep === TUTORIAL_STEP.GUARANTEED_CATCH) {
              rec.tutorialStep = TUTORIAL_STEP.TRAINER_BATTLE;
            }
            if (rec.tutorialStep >= TUTORIAL_STEP.TRAINER_BATTLE) {
              claimRewardOnce('catch_bonus', config.tutorialCatchBonusBalls ?? 3, 0);
            }
            break;
          case 'complete_trainer':
            if (rec.tutorialStep === TUTORIAL_STEP.TRAINER_BATTLE) {
              rec.tutorialStep = TUTORIAL_STEP.RULE_CARD;
            }
            if (rec.tutorialStep >= TUTORIAL_STEP.RULE_CARD) {
              claimRewardOnce('trainer_bonus', 0, config.tutorialTrainerBonusPotions ?? 2);
            }
            break;
          case 'agree_safety':
            if (!rec.safetyAgreedAt) rec.safetyAgreedAt = now;
            if (es.released) {
              rec.tutorialStep = TUTORIAL_STEP.DONE;
              if (!rec.modeExpiresAt) {
                rec.mode = 'gps';
                sendModeUpdate(rec.playerId, 'gps', null, 'event_released');
              }
            } else if (rec.tutorialStep < TUTORIAL_STEP.WAITING) {
              rec.tutorialStep = TUTORIAL_STEP.WAITING;
            }
            break;
          case 'ack_release':
            if (es.released && rec.tutorialStep === TUTORIAL_STEP.WAITING) {
              rec.tutorialStep = TUTORIAL_STEP.DONE;
              if (!rec.modeExpiresAt) {
                rec.mode = 'gps';
                sendModeUpdate(rec.playerId, 'gps', null, 'event_released');
              }
            }
            break;
        }
        rec.lastSeen = now;
        store.saveNow();
        sendMsg(conn.ws, {
          type: 'tutorial_update',
          tutorialStep: rec.tutorialStep,
          released: es.released,
          lateJoiner: Boolean(rec.lateJoiner),
          safetyAgreed: Boolean(rec.safetyAgreedAt),
          rewardsClaimed: [...rec.tutorialRewardsClaimed],
          rewardApplied,
          ...(stateUpdated ? { saveVersion: rec.saveVersion, state: rec.state } : {}),
        });
        return;
      }
      case 'pvp_challenge':
        if (store.getEventState().paused) {
          sendMsg(conn.ws, {
            type: 'error',
            code: 'event_paused',
            message: `Event is paused: ${store.getEventState().pauseReason ?? 'New battles are blocked.'}`,
          });
          return;
        }
        pvp.handleChallenge(rec, msg.targetPlayerId);
        return;
      case 'pvp_reply':
        pvp.handleReply(rec, msg.challengeId, msg.accept);
        return;
      case 'pvp_team':
        pvp.handleTeamSelect(rec, msg.matchId, msg.partyIdx);
        return;
      case 'pvp_action':
        pvp.handleAction(rec, msg.matchId, msg.turn, msg.action);
        return;
      case 'pvp_switch':
        pvp.handleForcedSwitch(rec, msg.matchId, msg.partyIdx);
        return;
      case 'league_checkin': {
        const res = league.checkIn(rec, msg.code);
        if (!res.ok) {
          sendMsg(conn.ws, { type: 'error', code: res.code, message: res.message });
        } else {
          sendMsg(conn.ws, { type: 'notice', text: 'Checked in for the League!', level: 'info' });
        }
        return;
      }
      case 'league_team': {
        const picks = msg.picks ?? (msg.partyIdx ?? []).map((idx) => ({ source: 'party' as const, idx }));
        const res = league.lockTeam(rec, picks);
        if (!res.ok) {
          sendMsg(conn.ws, { type: 'error', code: res.code, message: res.message });
        } else {
          sendMsg(conn.ws, { type: 'notice', text: 'League team locked at Lv.30!', level: 'info' });
        }
        return;
      }
      case 'gym_enter': {
        if (store.getEventState().paused) {
          sendMsg(conn.ws, {
            type: 'gym_denied',
            reason: `Event is paused: ${store.getEventState().pauseReason ?? 'New battles are blocked.'}`,
          });
          return;
        }
        if (getSpeedTracker(rec.playerId).isLocked()) {
          sendMsg(conn.ws, {
            type: 'gym_denied',
            reason: 'Slow down! Gym entry is paused while moving too fast.',
          });
          return;
        }
        const res = gyms.enterGym(rec, msg.code, nowFn());
        sendMsg(conn.ws, res.msg);
        return;
      }
      case 'gym_result': {
        const res = gyms.submitResult(rec, msg.ticketId, msg.won, nowFn());
        if (res.ok && res.changed) {
          rec.lastSeen = nowFn();
          store.recordGymBattleResult(res.msg.gymId, msg.won);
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
      case 'position': {
        expireManualModes(nowFn());
        if (rec.mode !== 'gps') {
          sendMsg(conn.ws, {
            type: 'error',
            code: 'invalid_mode',
            message: 'GPS position updates are disabled in manual mode.',
          });
          return;
        }
        const maxAccuracy = config.gpsMaxAccuracyM ?? 25;
        if (msg.accuracy > maxAccuracy) {
          sendMsg(conn.ws, {
            type: 'error',
            code: 'gps_low_accuracy',
            message: `GPS accuracy is too low (±${Math.round(msg.accuracy)}m > ${maxAccuracy}m).`,
          });
          return;
        }
        if (!world.gps) {
          sendMsg(conn.ws, {
            type: 'error',
            code: 'gps_unavailable',
            message: 'World GPS metadata is unavailable.',
          });
          return;
        }
        const now = nowFn();
        const raw = latLonToGrid(msg.lat, msg.lon, world.gps);
        const oob = getOutOfBoundsInfo(raw.row, raw.col, world.height, world.width);
        const [wr, wc] = findNearestWalkable(raw.row, raw.col, world as unknown as WorldData);
        const speed = getSpeedTracker(rec.playerId).recordPosition(msg.lat, msg.lon, now);
        rec.pos = { row: wr, col: wc, facing: rec.pos.facing };
        rec.lastSeen = now;
        store.scheduleSave();
        sendMsg(conn.ws, {
          type: 'position_update',
          row: wr,
          col: wc,
          facing: rec.pos.facing,
          speedLocked: speed.locked,
          outOfBounds: oob.outOfBounds,
          outOfBoundsDirection: oob.leftDirection,
          returnDirection: oob.returnDirection,
          ...(oob.outOfBounds
            ? { warning: oob.message }
            : speed.locked
              ? { warning: 'Slow down! Encounters and gym entry are paused.' }
              : {}),
        });
        return;
      }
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
        recordError();
        console.error('[PokeGrid Server] WS handler error:', err);
      }
    });

    ws.on('error', () => {
      // Prevent unhandled socket errors from stopping the process
    });

    ws.on('close', () => {
      allConns.delete(conn);
      if (conn.playerId && clients.get(conn.playerId) === conn) {
        const dcId = conn.playerId;
        clients.delete(dcId);
        pvp.handleDisconnect(dcId);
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
              topId: other.profile.topId,
              bottomId: other.profile.bottomId,
              hairId: other.profile.hairId,
              headgearId: other.profile.headgearId,
              miscId: other.profile.miscId,
              ramps: other.profile.ramps,
            },
            busy: pvp.isPlayerBusy(other.playerId),
          });
        }
      }
      sendMsg(me.conn.ws, { type: 'players', players: nearby });
    }
  }, playersBroadcastIntervalMs);
  broadcastTimer.unref?.();

  const pvpTickIntervalMs = options.pvpTickIntervalMs ?? 500;
  const pvpTimer = setInterval(() => {
    try {
      const t = nowFn();
      expireManualModes(t);
      pvp.tick(t);
      league.tick(t);
    } catch (err) {
      console.error('[PokeGrid Server] PvP/League tick error:', err);
    }
  }, pvpTickIntervalMs);
  pvpTimer.unref?.();

  const close = async (): Promise<void> => {
    clearInterval(heartbeatTimer);
    clearInterval(broadcastTimer);
    clearInterval(pvpTimer);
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
