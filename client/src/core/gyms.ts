import type { GymConfig, GymLossHint, GymTeamMember } from '../../../shared/protocol.ts';
import type { StorageAdapter } from '../storage/browserStorage.ts';

export const GYM_ACTIVE_TICKET_KEY = 'pokegrid_gym_active_ticket_v1';
export const GYM_PENDING_RESULTS_KEY = 'pokegrid_gym_pending_results_v1';

/** Team levels per earned-badge tier (0, 1, 2, 3+ badges). Single source of truth for server and client HUD. */
export const GYM_TIER_LEVELS: readonly (readonly number[])[] = [
  [9, 10],
  [14, 15, 16],
  [20, 21, 22],
  [26, 26, 27, 28],
];

/** Highest (ace) level of the next gym challenge for a player holding `badgesEarned` badges. */
export function getNextGymAceLevel(badgesEarned: number): number {
  const tierIdx = Math.max(0, Math.min(GYM_TIER_LEVELS.length - 1, Math.trunc(badgesEarned)));
  const levels = GYM_TIER_LEVELS[tierIdx];
  return levels[levels.length - 1];
}

export const GYM_LOSS_HINTS: Record<string, GymLossHint> = {
  rock: {
    gymId: 'rock',
    name: 'Rock Gym',
    type: 'Rock',
    counteredBy: 'Water, Grass, Ground, or Fighting',
    zoneName: 'West Meadow',
    examples: ['Poliwag', 'Psyduck', 'Bellsprout', 'Oddish', 'Mankey'],
  },
  water: {
    gymId: 'water',
    name: 'Water Gym',
    type: 'Water',
    counteredBy: 'Electric or Grass',
    zoneName: 'East Meadow',
    examples: ['Pikachu', 'Magnemite', 'Oddish'],
  },
  electric: {
    gymId: 'electric',
    name: 'Electric Gym',
    type: 'Electric',
    counteredBy: 'Ground',
    zoneName: 'East Meadow',
    examples: ['Diglett', 'Sandshrew'],
  },
  grass: {
    gymId: 'grass',
    name: 'Grass Gym',
    type: 'Grass',
    counteredBy: 'Fire, Flying, Bug, or Poison',
    zoneName: 'North Grove',
    examples: ['Growlithe', 'Vulpix', 'Pidgey', 'Spearow', 'Zubat'],
  },
  poison: {
    gymId: 'poison',
    name: 'Poison Gym',
    type: 'Poison',
    counteredBy: 'Ground or Psychic',
    zoneName: 'East Quad',
    examples: ['Abra', 'Drowzee', 'Diglett', 'Sandshrew'],
  },
  psychic: {
    gymId: 'psychic',
    name: 'Psychic Gym',
    type: 'Psychic',
    counteredBy: 'Ghost or Bug',
    zoneName: 'South Lawn',
    examples: ['Gastly', 'Caterpie', 'Weedle'],
  },
};

export function getGymLossHint(gymId: string): GymLossHint | null {
  return GYM_LOSS_HINTS[gymId] ?? null;
}

/** Exact buildingId lookup — no "next unearned badge" fallback (D8 part 2). */
export function findGymForBuilding(buildingId: number, gyms: readonly GymConfig[]): GymConfig | null {
  return gyms.find((g) => g.buildingId === buildingId) ?? null;
}

/** Parse printed gym QR content (raw code or optional `pokegrid:gym:CODE` format). */
export function parseGymQrPayload(raw: string): string {
  const trimmed = raw.trim();
  const prefix = /^pokegrid:gym:/i;
  const body = prefix.test(trimmed) ? trimmed.replace(prefix, '') : trimmed;
  return body.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 32);
}

export interface ActiveGymTicket {
  ticketId: string;
  gymId: string;
  badgeId: string;
  trainerSlug: string;
  team: GymTeamMember[];
  issuedAt: number;
  expiresAt: number;
}

export interface PendingGymResult {
  ticketId: string;
  gymId: string;
  badgeId: string;
  won: boolean;
  finishedAt: number;
  sendAfterMs: number;
}

function readJson<T>(storage: StorageAdapter, key: string): T | null {
  const raw = storage.getItem(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function clearKey(storage: StorageAdapter, key: string): void {
  try {
    if (typeof window !== 'undefined' && typeof window.localStorage?.removeItem === 'function') {
      window.localStorage.removeItem(key);
    }
  } catch {
    // Ignore storage removal errors
  }
  storage.setItem(key, '');
}

/**
 * Storage-backed tracker for the active gym ticket and unsent offline results.
 * - If the app closes/reloads while a ticket is active, it becomes a pending loss
 *   (5-minute cooldown once the minimum battle duration has passed).
 * - Offline results persist across reloads and are resent on reconnect until acked.
 */
export class GymTicketSync {
  private readonly storage: StorageAdapter;
  private readonly minBattleMs: number;
  private activeTicket: ActiveGymTicket | null = null;
  private pendingResults: PendingGymResult[] = [];

  constructor(storage: StorageAdapter, minBattleSec = 45, nowMs = Date.now()) {
    this.storage = storage;
    this.minBattleMs = Math.max(0, minBattleSec) * 1000;
    const savedPending = readJson<PendingGymResult[]>(storage, GYM_PENDING_RESULTS_KEY);
    if (Array.isArray(savedPending)) {
      this.pendingResults = savedPending.filter(
        (r) =>
          r &&
          typeof r.ticketId === 'string' &&
          typeof r.gymId === 'string' &&
          typeof r.badgeId === 'string' &&
          typeof r.won === 'boolean'
      );
    }
    const leftover = readJson<ActiveGymTicket>(storage, GYM_ACTIVE_TICKET_KEY);
    if (leftover && typeof leftover.ticketId === 'string' && typeof leftover.gymId === 'string') {
      // App closed mid-battle -> record loss cooldown on reconnect.
      this.pendingResults.push({
        ticketId: leftover.ticketId,
        gymId: leftover.gymId,
        badgeId: leftover.badgeId,
        won: false,
        finishedAt: nowMs,
        sendAfterMs: leftover.issuedAt + this.minBattleMs,
      });
      this.persistPending();
      clearKey(this.storage, GYM_ACTIVE_TICKET_KEY);
    }
  }

  private persistPending(): void {
    this.storage.setItem(GYM_PENDING_RESULTS_KEY, JSON.stringify(this.pendingResults));
  }

  public getActiveTicket(): ActiveGymTicket | null {
    return this.activeTicket;
  }

  public setActiveTicket(ticket: ActiveGymTicket): void {
    this.activeTicket = ticket;
    this.storage.setItem(GYM_ACTIVE_TICKET_KEY, JSON.stringify(ticket));
  }

  public clearActiveTicketWithoutResult(): void {
    this.activeTicket = null;
    clearKey(this.storage, GYM_ACTIVE_TICKET_KEY);
  }

  public recordResult(
    ticketId: string,
    gymId: string,
    badgeId: string,
    won: boolean,
    finishedAt = Date.now(),
    sendAfterMs = 0
  ): PendingGymResult {
    if (this.activeTicket?.ticketId === ticketId) {
      this.activeTicket = null;
      clearKey(this.storage, GYM_ACTIVE_TICKET_KEY);
    }
    const existing = this.pendingResults.find((r) => r.ticketId === ticketId);
    if (existing) return existing;
    const entry: PendingGymResult = {
      ticketId,
      gymId,
      badgeId,
      won,
      finishedAt,
      sendAfterMs,
    };
    this.pendingResults.push(entry);
    this.persistPending();
    return entry;
  }

  public getPendingResults(): PendingGymResult[] {
    return [...this.pendingResults];
  }

  public getReadyResults(nowMs = Date.now()): PendingGymResult[] {
    return this.pendingResults.filter((r) => nowMs >= r.sendAfterMs);
  }

  public deferResult(ticketId: string, sendAfterMs: number): void {
    const entry = this.pendingResults.find((r) => r.ticketId === ticketId);
    if (!entry) return;
    entry.sendAfterMs = Math.max(entry.sendAfterMs, sendAfterMs);
    this.persistPending();
  }

  public ackResult(ticketId: string): PendingGymResult | null {
    const idx = this.pendingResults.findIndex((r) => r.ticketId === ticketId);
    if (idx === -1) return null;
    const [removed] = this.pendingResults.splice(idx, 1);
    this.persistPending();
    return removed;
  }
}
