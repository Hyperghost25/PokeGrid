import crypto from 'node:crypto';
import type { PlayerPos, PlayerRecord, PublicPlayerRecord } from '../shared/protocol.ts';
import { isValidEventCodeFormat, normalizeEventCode } from './scripts/makeCodes.ts';
import type { JsonStore } from './store.ts';

export function generateToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

export function verifyToken(token: string, expectedHash: string): boolean {
  const actualBuf = Buffer.from(hashToken(token), 'hex');
  const expectedBuf = Buffer.from(expectedHash, 'hex');
  if (actualBuf.length === 0 || actualBuf.length !== expectedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

export function toPublicRecord(record: PlayerRecord): PublicPlayerRecord {
  const { tokenHash: _secret, eventCode: _code, ...rest } = record;
  return rest;
}

export function sanitizePlayerName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/\s+/g, ' ');
  if (cleaned.length < 1 || cleaned.length > 16) return null;
  if (!/^[A-Za-z0-9 _.'-]+$/.test(cleaned)) return null;
  return cleaned;
}

function createDefaultServerProfile(name: string): PlayerRecord['profile'] {
  return {
    hasCompletedOnboarding: false,
    name,
    title: 'EXPLORER',
    gender: 'boy',
    archetype: 'ace',
    hairId: 'spiky',
    headgearId: 'cap',
    ramps: {
      skin: { id: 'porcelain', label: 'Porcelain', highlight: '#ffe2cc', base: '#fbd2b4', shadow: '#d79e7a' },
      hair: { id: 'onyx', label: 'Onyx', highlight: '#4b5267', base: '#2c3140', shadow: '#181b26' },
      headgear: { id: 'crimson', label: 'League Red', highlight: '#ff6961', base: '#e53935', shadow: '#a61c1a' },
      jacket: { id: 'flame', label: 'Flame Red', highlight: '#ff6f61', base: '#e2463a', shadow: '#9f231b' },
      pants: { id: 'denim', label: 'Classic Denim', highlight: '#6395e8', base: '#396ec6', shadow: '#214585' },
      backpack: { id: 'teal', label: 'Aqua Pack', highlight: '#52d1c4', base: '#26a69a', shadow: '#136e65' },
    },
    starterSpecies: 'charmander',
    trainerIdNo: String(crypto.randomInt(10000, 100000)),
    createdAt: Date.now(),
  };
}

export interface JoinRateLimiterOptions {
  perIp?: number;
  perCode?: number;
  windowMs?: number;
  now?: () => number;
}

export type RateLimitResult =
  | { ok: true }
  | { ok: false; scope: 'ip' | 'code'; retryAfterSec: number };

export class JoinRateLimiter {
  private readonly perIp: number;
  private readonly perCode: number;
  private readonly windowMs: number;
  private readonly now: () => number;
  private readonly ipHits = new Map<string, number[]>();
  private readonly codeHits = new Map<string, number[]>();

  constructor(options: JoinRateLimiterOptions = {}) {
    this.perIp = options.perIp ?? 5;
    this.perCode = options.perCode ?? 5;
    this.windowMs = options.windowMs ?? 60_000;
    this.now = options.now ?? (() => Date.now());
  }

  private prune(map: Map<string, number[]>, key: string, ts: number): number[] {
    const cutoff = ts - this.windowMs;
    const prev = map.get(key) ?? [];
    const kept = prev.filter((t) => t > cutoff);
    if (kept.length === 0) map.delete(key);
    else map.set(key, kept);
    return kept;
  }

  public check(ip: string, rawCode: string): RateLimitResult {
    const ts = this.now();
    const ipKey = ip || 'unknown';
    const codeKey = normalizeEventCode(rawCode) || '__EMPTY__';

    const ipList = this.prune(this.ipHits, ipKey, ts);
    if (ipList.length >= this.perIp) {
      const retryAfterSec = Math.max(1, Math.ceil((ipList[0] + this.windowMs - ts) / 1000));
      return { ok: false, scope: 'ip', retryAfterSec };
    }

    const codeList = this.prune(this.codeHits, codeKey, ts);
    if (codeList.length >= this.perCode) {
      const retryAfterSec = Math.max(1, Math.ceil((codeList[0] + this.windowMs - ts) / 1000));
      return { ok: false, scope: 'code', retryAfterSec };
    }

    ipList.push(ts);
    codeList.push(ts);
    this.ipHits.set(ipKey, ipList);
    this.codeHits.set(codeKey, codeList);
    return { ok: true };
  }
}

export type JoinResult =
  | { ok: true; playerId: string; token: string; name: string; recovered: boolean }
  | { ok: false; status: number; code: string; message: string; retryAfterSec?: number };

export function joinWithEventCode(
  store: JsonStore,
  rateLimiter: JoinRateLimiter,
  ip: string,
  rawCode: unknown,
  rawName: unknown,
  startPos: PlayerPos,
  options?: { lateJoiner?: boolean; tutorialStep?: number }
): JoinResult {
  const code = normalizeEventCode(rawCode);
  const limit = rateLimiter.check(ip, code);
  if (!limit.ok) {
    return {
      ok: false,
      status: 429,
      code: 'rate_limited',
      message:
        limit.scope === 'ip'
          ? `Too many join attempts from this network. Retry in ${limit.retryAfterSec}s.`
          : `Too many join attempts for this code. Retry in ${limit.retryAfterSec}s.`,
      retryAfterSec: limit.retryAfterSec,
    };
  }

  if (!isValidEventCodeFormat(code)) {
    return { ok: false, status: 403, code: 'invalid_code', message: 'Invalid event code.' };
  }

  const entry = store.getEventCode(code);
  if (!entry) {
    return { ok: false, status: 403, code: 'invalid_code', message: 'Invalid event code.' };
  }

  const existing = entry.playerId ? store.getPlayer(entry.playerId) : undefined;
  if (existing) {
    // Dead-phone recovery: rotate token, keep playerId and progress.
    const newToken = generateToken();
    existing.tokenHash = hashToken(newToken);
    existing.lastSeen = Date.now();
    store.saveNow();
    return {
      ok: true,
      playerId: existing.playerId,
      token: newToken,
      name: existing.name,
      recovered: true,
    };
  }

  const name = sanitizePlayerName(rawName);
  if (!name) {
    return {
      ok: false,
      status: 400,
      code: 'invalid_name',
      message: 'Enter a trainer name (1–16 letters, numbers, or spaces).',
    };
  }

  const playerId = crypto.randomUUID();
  const token = generateToken();
  const now = Date.now();
  const created: PlayerRecord = {
    playerId,
    tokenHash: hashToken(token),
    eventCode: code,
    name,
    profile: createDefaultServerProfile(name),
    state: null,
    saveVersion: 0,
    badges: [],
    qualifiedAt: null,
    pos: { ...startPos },
    mode: 'manual',
    cooldowns: {},
    tutorialStep: options?.tutorialStep ?? 1,
    tutorialRewardsClaimed: [],
    lateJoiner: Boolean(options?.lateJoiner),
    safetyAgreedAt: null,
    lastSeen: now,
  };

  entry.playerId = playerId;
  entry.claimedAt = now;
  store.setPlayer(created);
  store.saveNow();

  return {
    ok: true,
    playerId,
    token,
    name,
    recovered: false,
  };
}

export type AuthResult =
  | { ok: true; record: PlayerRecord }
  | { ok: false; code: 'auth_failed'; message: string };

export function authenticatePlayer(
  store: JsonStore,
  playerId: string,
  token: string
): AuthResult {
  const existing = store.getPlayer(playerId);
  if (!existing || !verifyToken(token, existing.tokenHash)) {
    return { ok: false, code: 'auth_failed', message: 'Invalid player credentials.' };
  }
  existing.lastSeen = Date.now();
  store.scheduleSave();
  return { ok: true, record: existing };
}
