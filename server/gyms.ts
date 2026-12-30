import crypto from 'node:crypto';
import type { FireRedDatabase } from '../client/src/data/fireredTypes.ts';
import { GYM_TIER_LEVELS, getGymLossHint } from '../client/src/core/gyms.ts';
import type {
  EventConfig,
  GymConfig,
  GymTeamMember,
  PlayerRecord,
  ServerMessage,
} from '../shared/protocol.ts';

const TIER_LEVELS = GYM_TIER_LEVELS;

/** Exact Spec 07 teams indexed by gymId and tier (0, 1, 2, 3+ badges already held). */
export const GYM_TEAM_TIERS: Record<string, readonly (readonly string[])[]> = {
  rock: [
    ['geodude', 'onix'],
    ['geodude', 'rhyhorn', 'onix'],
    ['graveler', 'rhyhorn', 'onix'],
    ['graveler', 'kabuto', 'rhyhorn', 'onix'],
  ],
  water: [
    ['staryu', 'goldeen'],
    ['poliwag', 'goldeen', 'staryu'],
    ['poliwhirl', 'psyduck', 'starmie'],
    ['seaking', 'golduck', 'poliwhirl', 'starmie'],
  ],
  electric: [
    ['voltorb', 'pikachu'],
    ['voltorb', 'magnemite', 'pikachu'],
    ['magnemite', 'electabuzz', 'raichu'],
    ['electrode', 'magneton', 'electabuzz', 'raichu'],
  ],
  grass: [
    ['oddish', 'bellsprout'],
    ['oddish', 'exeggcute', 'tangela'],
    ['gloom', 'weepinbell', 'tangela'],
    ['gloom', 'weepinbell', 'exeggcute', 'tangela'],
  ],
  poison: [
    ['zubat', 'koffing'],
    ['ekans', 'grimer', 'koffing'],
    ['golbat', 'grimer', 'weezing'],
    ['arbok', 'golbat', 'muk', 'weezing'],
  ],
  psychic: [
    ['abra', 'drowzee'],
    ['drowzee', 'slowpoke', 'kadabra'],
    ['hypno', 'slowpoke', 'kadabra'],
    ['slowbro', 'mr_mime', 'hypno', 'kadabra'],
  ],
};

/** Fallback attacking moves for species (like Abra) with no damaging learnset move at low levels. */
export const ATTACKING_MOVE_OVERRIDES: Record<string, number> = {
  abra: 93, // CONFUSION (Psychic, power 50)
};

function isAttackingMove(db: FireRedDatabase, moveId: number): boolean {
  const mv = db.moves[String(moveId)];
  return Boolean(mv && (mv.power ?? 0) > 0);
}

function buildMovesAtLevel(slug: string, level: number, db: FireRedDatabase): number[] {
  const sp = db.species[slug];
  if (!sp) {
    throw new Error(`[PokeGrid Gyms] Missing species '${slug}' in firered_db.json`);
  }

  const learnedAtLevel: number[] = [];
  for (const [lv, moveId] of sp.learnset ?? []) {
    if (lv <= level && db.moves[String(moveId)]) {
      learnedAtLevel.push(moveId);
    }
  }

  // Deduplicate keeping latest learned position (authentic Gen 3 default moveset order).
  const deduped: number[] = [];
  for (const mid of learnedAtLevel) {
    const prevIdx = deduped.indexOf(mid);
    if (prevIdx !== -1) deduped.splice(prevIdx, 1);
    deduped.push(mid);
  }
  const chosen = deduped.slice(-4);

  if (!chosen.some((mid) => isAttackingMove(db, mid))) {
    const earlierAtk = [...deduped].reverse().find((mid) => isAttackingMove(db, mid));
    const override = ATTACKING_MOVE_OVERRIDES[slug];
    const fallbackAtk =
      earlierAtk ??
      (override && isAttackingMove(db, override) ? override : undefined) ??
      (isAttackingMove(db, 33) ? 33 : undefined);

    if (!fallbackAtk) {
      throw new Error(`[PokeGrid Gyms] No attacking move available for '${slug}' at Lv.${level}`);
    }
    if (chosen.length < 4) {
      chosen.unshift(fallbackAtk);
    } else {
      chosen[0] = fallbackAtk;
    }
  }

  return chosen;
}

export function buildGymTeam(gymId: string, badgesHeld: number, db: FireRedDatabase): GymTeamMember[] {
  const tiers = GYM_TEAM_TIERS[gymId];
  if (!tiers) {
    throw new Error(`[PokeGrid Gyms] Unknown gymId '${gymId}' — no team table configured`);
  }
  const tierIdx = Math.max(0, Math.min(3, Math.trunc(badgesHeld)));
  const slugs = tiers[tierIdx];
  const levels = TIER_LEVELS[tierIdx];
  return slugs.map((slug, idx) => {
    const sp = db.species[slug];
    if (!sp) {
      throw new Error(`[PokeGrid Gyms] Missing species '${slug}' for gym '${gymId}' tier ${tierIdx} in firered_db.json`);
    }
    const level = levels[idx];
    return {
      species: slug,
      speciesId: sp.id,
      level,
      moves: buildMovesAtLevel(slug, level, db),
    };
  });
}

export function validateGymConfigAndTeams(config: EventConfig, db: FireRedDatabase): void {
  const gyms = config.gyms;
  if (!Array.isArray(gyms)) {
    throw new Error('[PokeGrid Gyms] eventConfig.gyms must be an array');
  }
  const gymIds = new Set<string>();
  const badgeIds = new Set<string>();
  const buildingIds = new Set<number>();
  const codes = new Set<string>();

  for (const gym of gyms) {
    if (!gym || typeof gym.gymId !== 'string' || !gym.gymId.trim()) {
      throw new Error('[PokeGrid Gyms] Gym entry missing gymId');
    }
    if (typeof gym.name !== 'string' || !gym.name.trim()) {
      throw new Error(`[PokeGrid Gyms] Gym '${gym.gymId}' missing name`);
    }
    if (typeof gym.badgeId !== 'string' || !gym.badgeId.trim()) {
      throw new Error(`[PokeGrid Gyms] Gym '${gym.gymId}' missing badgeId`);
    }
    if (typeof gym.buildingId !== 'number' || !Number.isInteger(gym.buildingId)) {
      throw new Error(`[PokeGrid Gyms] Gym '${gym.gymId}' missing integer buildingId`);
    }
    if (typeof gym.code !== 'string' || !gym.code.trim()) {
      throw new Error(`[PokeGrid Gyms] Gym '${gym.gymId}' missing code`);
    }
    if (typeof gym.trainerSlug !== 'string' || !gym.trainerSlug.trim()) {
      throw new Error(`[PokeGrid Gyms] Gym '${gym.gymId}' missing trainerSlug`);
    }
    if (!db.trainers?.[gym.trainerSlug]) {
      throw new Error(
        `[PokeGrid Gyms] Gym '${gym.gymId}' references missing trainerSlug '${gym.trainerSlug}' in firered_db.json`
      );
    }

    const normCode = gym.code.trim().toUpperCase();
    if (gymIds.has(gym.gymId)) throw new Error(`[PokeGrid Gyms] Duplicate gymId '${gym.gymId}'`);
    if (badgeIds.has(gym.badgeId)) throw new Error(`[PokeGrid Gyms] Duplicate badgeId '${gym.badgeId}'`);
    if (buildingIds.has(gym.buildingId)) throw new Error(`[PokeGrid Gyms] Duplicate buildingId '${gym.buildingId}'`);
    if (codes.has(normCode)) throw new Error(`[PokeGrid Gyms] Duplicate gym code '${normCode}'`);
    gymIds.add(gym.gymId);
    badgeIds.add(gym.badgeId);
    buildingIds.add(gym.buildingId);
    codes.add(normCode);

    for (let tier = 0; tier < 4; tier++) {
      const team = buildGymTeam(gym.gymId, tier, db);
      for (const mon of team) {
        if (!mon.moves.some((mid) => isAttackingMove(db, mid))) {
          throw new Error(
            `[PokeGrid Gyms] Gym '${gym.gymId}' tier ${tier} mon '${mon.species}' Lv.${mon.level} lacks an attacking move`
          );
        }
      }
    }
  }
}

interface GymTicket {
  ticketId: string;
  playerId: string;
  gymId: string;
  badgeId: string;
  trainerSlug: string;
  team: GymTeamMember[];
  issuedAt: number;
  expiresAt: number;
  used: boolean;
}

export interface GymManagerOptions {
  config: EventConfig;
  db: FireRedDatabase;
  now?: () => number;
  isInPvp?: (playerId: string) => boolean;
}

export type GymEnterResult =
  | { ok: true; msg: Extract<ServerMessage, { type: 'gym_ticket' }> }
  | { ok: false; msg: Extract<ServerMessage, { type: 'gym_denied' }> };

export type GymSubmitResult =
  | {
      ok: true;
      changed: true;
      msg: Extract<ServerMessage, { type: 'badge_granted' | 'gym_loss_recorded' }>;
    }
  | {
      ok: false;
      code: string;
      message: string;
      terminal: boolean;
      retryAfterSec?: number;
      msg: Extract<ServerMessage, { type: 'error' }>;
    };

export class GymManager {
  private readonly config: EventConfig;
  private readonly db: FireRedDatabase;
  private readonly nowFn: () => number;
  private readonly isInPvpFn: (playerId: string) => boolean;
  private readonly gymsById = new Map<string, GymConfig>();
  private readonly liveCodes = new Map<string, string>(); // gymId -> uppercase code
  private readonly tickets = new Map<string, GymTicket>();

  constructor(options: GymManagerOptions) {
    this.config = options.config;
    this.db = options.db;
    this.nowFn = options.now ?? (() => Date.now());
    this.isInPvpFn = options.isInPvp ?? (() => false);

    validateGymConfigAndTeams(this.config, this.db);
    for (const gym of this.config.gyms) {
      this.gymsById.set(gym.gymId, gym);
      this.liveCodes.set(gym.gymId, gym.code.trim().toUpperCase());
    }
  }

  public setGymCode(gymId: string, newCode: string): boolean {
    const gym = this.gymsById.get(gymId);
    const norm = newCode.trim().toUpperCase();
    if (!gym || !norm) return false;
    for (const [id, code] of this.liveCodes) {
      if (id !== gymId && code === norm) return false;
    }
    this.liveCodes.set(gymId, norm);
    return true;
  }

  public getGymCode(gymId: string): string | null {
    return this.liveCodes.get(gymId) ?? null;
  }

  public getAllLiveCodes(): Record<string, string> {
    return Object.fromEntries(this.liveCodes);
  }

  public clearActiveTickets(playerId: string): number {
    let cleared = 0;
    for (const ticket of this.tickets.values()) {
      if (ticket.playerId === playerId && !ticket.used) {
        ticket.used = true;
        cleared += 1;
      }
    }
    return cleared;
  }

  private findGymByCode(rawCode: string): GymConfig | null {
    const norm = rawCode.trim().toUpperCase();
    if (!norm) return null;
    for (const [gymId, code] of this.liveCodes) {
      if (code === norm) return this.gymsById.get(gymId) ?? null;
    }
    return null;
  }

  private hasBadge(rec: PlayerRecord, gym: GymConfig): boolean {
    return rec.badges.some((b) => b.gymId === gym.gymId || b.gymId === gym.badgeId);
  }

  public hasActiveTicket(playerId: string, nowMs: number): boolean {
    for (const ticket of this.tickets.values()) {
      if (ticket.playerId !== playerId || ticket.used) continue;
      if (nowMs <= ticket.expiresAt) return true;
      ticket.used = true;
    }
    return false;
  }

  public enterGym(rec: PlayerRecord, rawCode: string, nowMs = this.nowFn()): GymEnterResult {
    const gym = this.findGymByCode(rawCode);
    if (!gym) {
      return { ok: false, msg: { type: 'gym_denied', reason: 'Invalid gym code.' } };
    }
    if (this.hasBadge(rec, gym)) {
      return { ok: false, msg: { type: 'gym_denied', reason: `You already earned the ${gym.name} badge.` } };
    }
    const cooldownUntil = rec.cooldowns[gym.gymId] ?? 0;
    if (cooldownUntil > nowMs) {
      const secs = Math.max(1, Math.ceil((cooldownUntil - nowMs) / 1000));
      return {
        ok: false,
        msg: { type: 'gym_denied', reason: `${gym.name} is on cooldown for ${secs}s.` },
      };
    }
    if (this.isInPvpFn(rec.playerId) || this.hasActiveTicket(rec.playerId, nowMs)) {
      return { ok: false, msg: { type: 'gym_denied', reason: 'Finish your current battle first.' } };
    }

    const ttlMs = (this.config.gymTicketTtlSec ?? 1200) * 1000;
    const team = buildGymTeam(gym.gymId, rec.badges.length, this.db);
    const ticket: GymTicket = {
      ticketId: crypto.randomBytes(16).toString('hex'),
      playerId: rec.playerId,
      gymId: gym.gymId,
      badgeId: gym.badgeId,
      trainerSlug: gym.trainerSlug,
      team,
      issuedAt: nowMs,
      expiresAt: nowMs + ttlMs,
      used: false,
    };
    this.tickets.set(ticket.ticketId, ticket);

    return {
      ok: true,
      msg: {
        type: 'gym_ticket',
        ticketId: ticket.ticketId,
        gymId: ticket.gymId,
        badgeId: ticket.badgeId,
        trainerSlug: ticket.trainerSlug,
        team,
        issuedAt: ticket.issuedAt,
        expiresAt: ticket.expiresAt,
      },
    };
  }

  public submitResult(
    rec: PlayerRecord,
    ticketId: string,
    won: boolean,
    nowMs = this.nowFn()
  ): GymSubmitResult {
    const ticket = this.tickets.get(ticketId);
    if (!ticket) {
      const message = 'Unknown gym ticket.';
      return { ok: false, code: 'ticket_invalid', message, terminal: true, msg: { type: 'error', code: 'ticket_invalid', message } };
    }
    if (ticket.playerId !== rec.playerId) {
      const message = 'This gym ticket belongs to another player.';
      return { ok: false, code: 'ticket_not_owned', message, terminal: true, msg: { type: 'error', code: 'ticket_not_owned', message } };
    }
    if (ticket.used) {
      const message = 'This gym ticket was already used.';
      return { ok: false, code: 'ticket_used', message, terminal: true, msg: { type: 'error', code: 'ticket_used', message } };
    }
    if (nowMs > ticket.expiresAt) {
      ticket.used = true;
      const message = 'This gym ticket expired.';
      return { ok: false, code: 'ticket_expired', message, terminal: true, msg: { type: 'error', code: 'ticket_expired', message } };
    }

    const minBattleMs = (this.config.gymMinBattleSec ?? 45) * 1000;
    const elapsedMs = nowMs - ticket.issuedAt;
    if (elapsedMs < minBattleMs) {
      const retryAfterSec = Math.max(1, Math.ceil((minBattleMs - elapsedMs) / 1000));
      const message = `Gym battle result submitted too soon. Wait ${retryAfterSec}s.`;
      return {
        ok: false,
        code: 'battle_too_short',
        message,
        terminal: false,
        retryAfterSec,
        msg: { type: 'error', code: 'battle_too_short', message },
      };
    }

    const gym = this.gymsById.get(ticket.gymId);
    ticket.used = true;

    if (won) {
      if (gym && this.hasBadge(rec, gym)) {
        const message = 'You already hold this gym badge.';
        return { ok: false, code: 'badge_already_held', message, terminal: true, msg: { type: 'error', code: 'badge_already_held', message } };
      }

      rec.badges.push({ gymId: ticket.gymId, at: nowMs });
      delete rec.cooldowns[ticket.gymId];

      const required = this.config.badgesRequired ?? 4;
      const cutoffMs = Date.parse(this.config.qualificationCutoff);
      if (
        rec.qualifiedAt === null &&
        rec.badges.length >= required &&
        Number.isFinite(cutoffMs) &&
        ticket.issuedAt <= cutoffMs
      ) {
        rec.qualifiedAt = nowMs;
      }

      if (rec.state) {
        for (const b of rec.state.badges) {
          if (b.id === ticket.badgeId || b.id === ticket.gymId) b.earned = true;
        }
      }

      return {
        ok: true,
        changed: true,
        msg: {
          type: 'badge_granted',
          gymId: ticket.gymId,
          badgeId: ticket.badgeId,
          total: rec.badges.length,
          qualified: rec.qualifiedAt !== null,
          qualifiedAt: rec.qualifiedAt,
        },
      };
    }

    const cooldownUntil = nowMs + (this.config.gymLossCooldownSec ?? 300) * 1000;
    rec.cooldowns[ticket.gymId] = cooldownUntil;
    const hint = getGymLossHint(ticket.gymId) ?? {
      gymId: ticket.gymId,
      name: gym?.name ?? ticket.gymId,
      type: ticket.gymId,
      counteredBy: 'a super-effective type',
      zoneName: 'Campus Grounds',
      examples: [],
    };
    return {
      ok: true,
      changed: true,
      msg: {
        type: 'gym_loss_recorded',
        gymId: ticket.gymId,
        badgeId: ticket.badgeId,
        cooldownUntil,
        hint,
      },
    };
  }
}
