import type { FireRedDatabase, MonInstance } from '../client/src/data/fireredTypes.ts';
import { normalizeTeamForPvp } from '../client/src/pvp/pvpSession.ts';
import type {
  EventConfig,
  LeagueAuditEntry,
  LeagueMatchEntry,
  LeagueMonSummary,
  LeagueMyState,
  LeaguePhase,
  LeaguePlayerEntry,
  LeaguePoolOption,
  LeaguePublicSnapshot,
  LeagueStandingRow,
  LeagueTeamPick,
  PersistedLeagueState,
  PlayerRecord,
  ServerMessage,
} from '../shared/protocol.ts';
import type { JsonStore } from './store.ts';
import type { LeagueMatchEventPayload, PvpManager } from './pvp.ts';

const MAX_AUDIT_LOG = 500;

interface InternalLeaguePlayer extends LeaguePlayerEntry {
  lockedTeam: MonInstance[] | null;
  notice: string | null;
}

interface StoredLeagueState {
  phase: LeaguePhase;
  cutoffAt: number | null;
  checkInEndsAt: number | null;
  teamLockEndsAt: number | null;
  paused: boolean;
  pauseReason: string | null;
  pausedAt: number | null;
  bracketSize: number;
  currentRound: number;
  totalRounds: number;
  roundEndsAt: number | null;
  remainingRoundMs: number | null;
  championId: string | null;
  championName: string | null;
  soleQualifier: boolean;
  players: Record<string, InternalLeaguePlayer>;
  matches: LeagueMatchEntry[];
  auditLog: LeagueAuditEntry[];
  nonQualifierNotice: string | null;
}

export interface LeagueManagerOptions {
  db: FireRedDatabase;
  config: EventConfig;
  store: JsonStore;
  pvp: PvpManager;
  now?: () => number;
  sendToPlayer?: (playerId: string, msg: ServerMessage) => void;
  isPlayerOnline?: (playerId: string) => boolean;
}

export type LeagueActionResult =
  | { ok: true; playerId?: string; snapshot: LeaguePublicSnapshot }
  | { ok: false; code: string; message: string };

export function nextPowerOfTwo(n: number): number {
  if (n <= 1) return Math.max(0, n);
  let p = 1;
  while (p < n) p *= 2;
  return p;
}

function buildSeedOrder(size: number): number[] {
  let order = [1];
  while (order.length < size) {
    const nextSize = order.length * 2;
    const next: number[] = [];
    for (const s of order) {
      next.push(s);
      next.push(nextSize + 1 - s);
    }
    order = next;
  }
  return order;
}

function getRoundLabel(round: number, totalRounds: number): string {
  if (round === totalRounds) return 'Final';
  if (round === totalRounds - 1 && totalRounds >= 2) return 'Semifinals';
  if (round === totalRounds - 2 && totalRounds >= 3) return 'Quarterfinals';
  return `Round ${round}`;
}

export interface BracketEntrant {
  playerId: string;
  name: string;
  seed: number;
}

export function buildBracketMatches(entrants: BracketEntrant[]): {
  bracketSize: number;
  totalRounds: number;
  matches: LeagueMatchEntry[];
} {
  const n = entrants.length;
  if (n === 0) return { bracketSize: 0, totalRounds: 0, matches: [] };
  if (n === 1) return { bracketSize: 1, totalRounds: 0, matches: [] };

  const sorted = [...entrants].sort((a, b) => a.seed - b.seed);
  const bySeed = new Map<number, BracketEntrant>();
  for (const e of sorted) bySeed.set(e.seed, e);

  const bracketSize = nextPowerOfTwo(n);
  const totalRounds = Math.round(Math.log2(bracketSize));
  const seedOrder = buildSeedOrder(bracketSize);
  const matches: LeagueMatchEntry[] = [];
  const byRound = new Map<number, LeagueMatchEntry[]>();

  for (let round = 1; round <= totalRounds; round += 1) {
    const matchCount = bracketSize / Math.pow(2, round);
    const label = getRoundLabel(round, totalRounds);
    const list: LeagueMatchEntry[] = [];
    for (let slot = 0; slot < matchCount; slot += 1) {
      const m: LeagueMatchEntry = {
        matchId: `lm-r${round}-${slot}`,
        round,
        roundLabel: label,
        slot,
        isFinal: round === totalRounds,
        isBye: false,
        playerAId: null,
        playerBId: null,
        playerAName: null,
        playerBName: null,
        seedA: null,
        seedB: null,
        status: 'pending',
        winnerId: null,
        winnerName: null,
        winReason: null,
        pvpMatchId: null,
        startedAt: null,
        finishedAt: null,
        live: null,
      };
      list.push(m);
      matches.push(m);
    }
    byRound.set(round, list);
  }

  const r1 = byRound.get(1) ?? [];
  for (let slot = 0; slot < r1.length; slot += 1) {
    const sA = seedOrder[slot * 2]!;
    const sB = seedOrder[slot * 2 + 1]!;
    const eA = bySeed.get(sA) ?? null;
    const eB = bySeed.get(sB) ?? null;
    const m = r1[slot]!;

    // Keep the present entrant in side A for readability on byes.
    if (eA && !eB) {
      m.playerAId = eA.playerId;
      m.playerAName = eA.name;
      m.seedA = eA.seed;
      m.isBye = true;
      m.status = 'bye';
      m.winnerId = eA.playerId;
      m.winnerName = eA.name;
      m.winReason = 'bye';
    } else if (!eA && eB) {
      m.playerAId = eB.playerId;
      m.playerAName = eB.name;
      m.seedA = eB.seed;
      m.isBye = true;
      m.status = 'bye';
      m.winnerId = eB.playerId;
      m.winnerName = eB.name;
      m.winReason = 'bye';
    } else if (eA && eB) {
      m.playerAId = eA.playerId;
      m.playerAName = eA.name;
      m.seedA = eA.seed;
      m.playerBId = eB.playerId;
      m.playerBName = eB.name;
      m.seedB = eB.seed;
    }

    if (m.isBye && m.winnerId && totalRounds >= 2) {
      const parent = byRound.get(2)?.[Math.floor(slot / 2)];
      if (parent) {
        const winnerEntrant = bySeed.get(m.seedA ?? m.seedB ?? 0);
        if (winnerEntrant) {
          if (slot % 2 === 0) {
            parent.playerAId = winnerEntrant.playerId;
            parent.playerAName = winnerEntrant.name;
            parent.seedA = winnerEntrant.seed;
          } else {
            parent.playerBId = winnerEntrant.playerId;
            parent.playerBName = winnerEntrant.name;
            parent.seedB = winnerEntrant.seed;
          }
        }
      }
    }
  }

  return { bracketSize, totalRounds, matches };
}

function csvCell(value: string | number | null | undefined): string {
  const raw = value === null || value === undefined ? '' : String(value);
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function formatStandingsCsv(snapshot: LeaguePublicSnapshot): string {
  const header = 'rank,name,playerId,seed,badges,qualifiedAt,eliminatedRound,status';
  const rows = snapshot.standings.map((row) =>
    [
      csvCell(row.rank),
      csvCell(row.name),
      csvCell(row.playerId),
      csvCell(row.seed),
      csvCell(row.badges),
      csvCell(row.qualifiedAt ? new Date(row.qualifiedAt).toISOString() : ''),
      csvCell(row.eliminatedRound),
      csvCell(row.status),
    ].join(',')
  );
  return [header, ...rows].join('\n') + '\n';
}

function summarizeMon(mon: MonInstance): LeagueMonSummary {
  return {
    species: mon.species,
    name: mon.name,
    hp: mon.hp,
    maxHp: mon.maxHp,
    level: mon.level,
    status: mon.status,
  };
}

function lastBadgeAtOf(rec: PlayerRecord): number | null {
  if (!rec.badges || rec.badges.length === 0) return null;
  let max = rec.badges[0]!.at;
  for (const b of rec.badges) {
    if (b.at > max) max = b.at;
  }
  return max;
}

function createEmptyState(): StoredLeagueState {
  return {
    phase: 'idle',
    cutoffAt: null,
    checkInEndsAt: null,
    teamLockEndsAt: null,
    paused: false,
    pauseReason: null,
    pausedAt: null,
    bracketSize: 0,
    currentRound: 0,
    totalRounds: 0,
    roundEndsAt: null,
    remainingRoundMs: null,
    championId: null,
    championName: null,
    soleQualifier: false,
    players: {},
    matches: [],
    auditLog: [],
    nonQualifierNotice: null,
  };
}

function buildPlayerPool(rec: PlayerRecord | undefined): Array<{
  pick: LeagueTeamPick;
  mon: MonInstance;
}> {
  if (!rec?.state) return [];
  const out: Array<{ pick: LeagueTeamPick; mon: MonInstance }> = [];
  rec.state.party.forEach((mon, idx) => {
    out.push({ pick: { source: 'party', idx }, mon });
  });
  (rec.state.pcBox ?? []).forEach((mon, idx) => {
    out.push({ pick: { source: 'box', idx }, mon });
  });
  return out;
}

function toPoolOptions(rec: PlayerRecord | undefined): LeaguePoolOption[] {
  return buildPlayerPool(rec).map(({ pick, mon }) => ({
    source: pick.source,
    idx: pick.idx,
    species: mon.species,
    name: mon.name,
    level: mon.level,
    maxHp: mon.maxHp,
    moves: mon.moves.map((m) => m.name),
  }));
}

export class LeagueManager {
  private readonly db: FireRedDatabase;
  private readonly config: EventConfig;
  private readonly store: JsonStore;
  private readonly pvp: PvpManager;
  private readonly nowFn: () => number;
  private readonly sendToPlayerFn: (playerId: string, msg: ServerMessage) => void;
  private readonly isPlayerOnlineFn: (playerId: string) => boolean;
  private readonly listeners = new Set<(snap: LeaguePublicSnapshot) => void>();
  private state: StoredLeagueState;

  constructor(opts: LeagueManagerOptions) {
    this.db = opts.db;
    this.config = opts.config;
    this.store = opts.store;
    this.pvp = opts.pvp;
    this.nowFn = opts.now ?? (() => Date.now());
    this.sendToPlayerFn = opts.sendToPlayer ?? (() => {});
    this.isPlayerOnlineFn = opts.isPlayerOnline ?? (() => false);
    this.state = this.restoreState();
  }

  private get venue(): string {
    return this.config.leagueVenue ?? 'Main Venue';
  }

  private get venueCode(): string {
    return (this.config.leagueVenueCode ?? 'ARENA7').trim().toUpperCase();
  }

  private get checkInMs(): number {
    return (this.config.leagueCheckInSec ?? 600) * 1000;
  }

  private get teamLockMs(): number {
    return (this.config.leagueTeamLockSec ?? 180) * 1000;
  }

  private get matchLimitMs(): number {
    return (this.config.matchLimitSec ?? 480) * 1000;
  }

  private get leagueLevel(): number {
    return this.config.leagueLevel ?? 30;
  }

  private get teamSize(): number {
    return this.config.leagueTeamSize ?? 3;
  }

  private restoreState(): StoredLeagueState {
    const saved = this.store.getLeagueState();
    if (!saved || typeof saved !== 'object') return createEmptyState();
    const s = saved as Partial<StoredLeagueState>;
    const empty = createEmptyState();
    return {
      phase: typeof s.phase === 'string' ? (s.phase as LeaguePhase) : empty.phase,
      cutoffAt: typeof s.cutoffAt === 'number' ? s.cutoffAt : null,
      checkInEndsAt: typeof s.checkInEndsAt === 'number' ? s.checkInEndsAt : null,
      teamLockEndsAt: typeof s.teamLockEndsAt === 'number' ? s.teamLockEndsAt : null,
      paused: Boolean(s.paused),
      pauseReason: typeof s.pauseReason === 'string' ? s.pauseReason : null,
      pausedAt: typeof s.pausedAt === 'number' ? s.pausedAt : null,
      bracketSize: typeof s.bracketSize === 'number' ? s.bracketSize : 0,
      currentRound: typeof s.currentRound === 'number' ? s.currentRound : 0,
      totalRounds: typeof s.totalRounds === 'number' ? s.totalRounds : 0,
      roundEndsAt: typeof s.roundEndsAt === 'number' ? s.roundEndsAt : null,
      remainingRoundMs: typeof s.remainingRoundMs === 'number' ? s.remainingRoundMs : null,
      championId: typeof s.championId === 'string' ? s.championId : null,
      championName: typeof s.championName === 'string' ? s.championName : null,
      soleQualifier: Boolean(s.soleQualifier),
      players: s.players && typeof s.players === 'object' ? structuredClone(s.players) : {},
      matches: Array.isArray(s.matches) ? structuredClone(s.matches) : [],
      auditLog: Array.isArray(s.auditLog) ? structuredClone(s.auditLog) : [],
      nonQualifierNotice: typeof s.nonQualifierNotice === 'string' ? s.nonQualifierNotice : null,
    };
  }

  private persist(): void {
    this.store.setLeagueState(structuredClone(this.state) as unknown as PersistedLeagueState);
    this.store.saveNow();
  }

  private logAudit(action: string, actor: string, details: string): void {
    this.state.auditLog.push({
      at: this.nowFn(),
      action,
      actor,
      details,
    });
    if (this.state.auditLog.length > MAX_AUDIT_LOG) {
      this.state.auditLog.splice(0, this.state.auditLog.length - MAX_AUDIT_LOG);
    }
  }

  public subscribe(listener: (snap: LeaguePublicSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private broadcastUpdate(): void {
    const snap = this.getPublicSnapshot();
    for (const listener of this.listeners) {
      try {
        listener(snap);
      } catch {
        // Ignore broken listener streams
      }
    }
    for (const rec of this.store.getAllPlayers()) {
      if (this.isPlayerOnlineFn(rec.playerId)) {
        this.sendUpdateTo(rec.playerId, snap);
      }
    }
  }

  public sendUpdateTo(playerId: string, existingSnap?: LeaguePublicSnapshot): void {
    const snap = existingSnap ?? this.getPublicSnapshot();
    this.sendToPlayerFn(playerId, {
      type: 'league_update',
      bracket: snap,
      myMatch: this.getMyState(playerId),
      roundEndsAt: snap.roundEndsAt,
    });
  }

  private toPublicPlayer(entry: InternalLeaguePlayer): LeaguePlayerEntry {
    return {
      playerId: entry.playerId,
      name: entry.name,
      seed: entry.seed,
      qualifiedAt: entry.qualifiedAt,
      badgeCount: entry.badgeCount,
      lastBadgeAt: entry.lastBadgeAt,
      addedLate: entry.addedLate,
      addedAsNextBest: entry.addedAsNextBest,
      checkedIn: entry.checkedIn,
      checkedInAt: entry.checkedInAt,
      teamLocked: entry.teamLocked,
      teamLockedAt: entry.teamLockedAt,
      teamCount: entry.teamCount,
      removed: entry.removed,
      eliminatedRound: entry.eliminatedRound,
      finalRank: entry.finalRank,
    };
  }

  private computeStandings(): LeagueStandingRow[] {
    const activeEntries = Object.values(this.state.players).filter(
      (p) => p.seed !== null || p.checkedIn || p.addedAsNextBest
    );
    if (activeEntries.length === 0) return [];

    const ranked = [...activeEntries].sort((a, b) => {
      const aChamp = a.playerId === this.state.championId ? 1 : 0;
      const bChamp = b.playerId === this.state.championId ? 1 : 0;
      if (aChamp !== bChamp) return bChamp - aChamp;

      const aActive = a.eliminatedRound === null && !a.removed ? 1 : 0;
      const bActive = b.eliminatedRound === null && !b.removed ? 1 : 0;
      if (aActive !== bActive) return bActive - aActive;

      const aElim = a.eliminatedRound ?? -1;
      const bElim = b.eliminatedRound ?? -1;
      if (aElim !== bElim) return bElim - aElim;

      const aSeed = a.seed ?? Number.MAX_SAFE_INTEGER;
      const bSeed = b.seed ?? Number.MAX_SAFE_INTEGER;
      if (aSeed !== bSeed) return aSeed - bSeed;

      return a.playerId.localeCompare(b.playerId);
    });

    const rows: LeagueStandingRow[] = [];
    for (let i = 0; i < ranked.length; i += 1) {
      const p = ranked[i]!;
      let rank = i + 1;
      if (i > 0) {
        const prev = ranked[i - 1]!;
        if (
          p.playerId !== this.state.championId &&
          prev.playerId !== this.state.championId &&
          p.eliminatedRound !== null &&
          p.eliminatedRound === prev.eliminatedRound
        ) {
          rank = rows[i - 1]!.rank;
        }
      }
      const status =
        p.playerId === this.state.championId
          ? this.state.soleQualifier
            ? 'champion (sole qualifier)'
            : 'champion'
          : p.removed
            ? 'removed'
            : p.eliminatedRound !== null
              ? `eliminated R${p.eliminatedRound}`
              : this.state.phase === 'checkin'
                ? p.checkedIn
                  ? 'checked in'
                  : 'pending check-in'
                : 'active';
      rows.push({
        rank,
        playerId: p.playerId,
        name: p.name,
        seed: p.seed,
        badges: p.badgeCount,
        qualifiedAt: p.qualifiedAt,
        eliminatedRound: p.eliminatedRound,
        status,
      });
    }
    return rows;
  }

  public getPublicSnapshot(): LeaguePublicSnapshot {
    const players = Object.values(this.state.players)
      .map((p) => this.toPublicPlayer(p))
      .sort((a, b) => {
        const sa = a.seed ?? Number.MAX_SAFE_INTEGER;
        const sb = b.seed ?? Number.MAX_SAFE_INTEGER;
        if (sa !== sb) return sa - sb;
        const qa = a.qualifiedAt ?? Number.MAX_SAFE_INTEGER;
        const qb = b.qualifiedAt ?? Number.MAX_SAFE_INTEGER;
        if (qa !== qb) return qa - qb;
        return a.playerId.localeCompare(b.playerId);
      });

    const matches = this.state.matches.map((m) => {
      const live = m.status === 'active' && m.pvpMatchId ? this.pvp.getLiveSnapshot(m.pvpMatchId) : null;
      return { ...m, live };
    });

    const roundEndsAt =
      this.state.phase === 'checkin'
        ? this.state.checkInEndsAt
        : this.state.phase === 'team_select'
          ? this.state.teamLockEndsAt
          : this.state.phase === 'round_active'
            ? this.state.roundEndsAt
            : null;

    return {
      phase: this.state.phase,
      venue: this.venue,
      cutoffAt: this.state.cutoffAt,
      checkInEndsAt: this.state.checkInEndsAt,
      teamLockEndsAt: this.state.teamLockEndsAt,
      paused: this.state.paused,
      pauseReason: this.state.pauseReason,
      bracketSize: this.state.bracketSize,
      currentRound: this.state.currentRound,
      totalRounds: this.state.totalRounds,
      roundEndsAt,
      championId: this.state.championId,
      championName: this.state.championName,
      soleQualifier: this.state.soleQualifier,
      players,
      matches,
      auditLog: [...this.state.auditLog],
      standings: this.computeStandings(),
    };
  }

  public getMyState(playerId: string): LeagueMyState {
    const entry = this.state.players[playerId];
    const rec = this.store.getPlayer(playerId);
    const activeMatchEntry = this.state.matches.find(
      (m) =>
        (m.status === 'active' || m.status === 'pending') &&
        (m.playerAId === playerId || m.playerBId === playerId)
    );
    const pool =
      this.state.phase === 'team_select' && entry && entry.checkedIn && !entry.removed && !entry.teamLocked
        ? toPoolOptions(rec)
        : null;
    const requiredCount = pool ? Math.min(this.teamSize, pool.length) : this.teamSize;
    const notice = entry?.notice ?? this.state.nonQualifierNotice;

    return {
      isQualifier: Boolean(entry && !entry.removed),
      checkedIn: Boolean(entry?.checkedIn),
      teamLocked: Boolean(entry?.teamLocked),
      lockedTeam: entry?.lockedTeam ? entry.lockedTeam.map(summarizeMon) : null,
      pool,
      requiredCount,
      activeMatch: activeMatchEntry
        ? {
            matchId: activeMatchEntry.matchId,
            round: activeMatchEntry.round,
            roundLabel: activeMatchEntry.roundLabel,
            opponentName:
              activeMatchEntry.playerAId === playerId
                ? activeMatchEntry.playerBName ?? 'BYE'
                : activeMatchEntry.playerAName ?? 'BYE',
            pvpMatchId: activeMatchEntry.pvpMatchId,
            status: activeMatchEntry.status,
          }
        : null,
      eliminated: Boolean(entry && (entry.eliminatedRound !== null || entry.removed)),
      isChampion: this.state.championId === playerId,
      notice,
    };
  }

  private ensureEntry(rec: PlayerRecord, opts: { addedLate?: boolean; addedAsNextBest?: boolean } = {}): InternalLeaguePlayer {
    const existing = this.state.players[rec.playerId];
    if (existing) return existing;
    const entry: InternalLeaguePlayer = {
      playerId: rec.playerId,
      name: rec.name,
      seed: null,
      qualifiedAt: rec.qualifiedAt,
      badgeCount: rec.badges.length,
      lastBadgeAt: lastBadgeAtOf(rec),
      addedLate: Boolean(opts.addedLate),
      addedAsNextBest: Boolean(opts.addedAsNextBest),
      checkedIn: false,
      checkedInAt: null,
      teamLocked: false,
      teamLockedAt: null,
      teamCount: 0,
      removed: false,
      eliminatedRound: null,
      finalRank: null,
      lockedTeam: null,
      notice: `Qualified: go to ${this.venue}`,
    };
    this.state.players[rec.playerId] = entry;
    return entry;
  }

  public freezeCutoff(actor = 'organiser'): LeagueActionResult {
    const nowMs = this.nowFn();
    if (this.state.phase !== 'idle') {
      return { ok: false, code: 'already_frozen', message: 'Cutoff has already been frozen.' };
    }
    this.state.phase = 'checkin';
    this.state.cutoffAt = nowMs;
    this.state.checkInEndsAt = nowMs + this.checkInMs;
    this.state.teamLockEndsAt = null;
    this.state.paused = false;
    this.state.pauseReason = null;
    this.state.pausedAt = null;
    this.state.players = {};
    this.state.matches = [];
    this.state.championId = null;
    this.state.championName = null;
    this.state.soleQualifier = false;
    this.state.nonQualifierNotice = 'Keep playing';

    let qualCount = 0;
    for (const rec of this.store.getAllPlayers()) {
      if (rec.qualifiedAt !== null) {
        const entry = this.ensureEntry(rec);
        entry.notice = `Qualified: go to ${this.venue}`;
        qualCount += 1;
        this.sendToPlayerFn(rec.playerId, {
          type: 'notice',
          text: entry.notice,
          level: 'info',
        });
      } else {
        this.sendToPlayerFn(rec.playerId, {
          type: 'notice',
          text: 'Keep playing',
          level: 'info',
        });
      }
    }

    this.logAudit('freeze_cutoff', actor, `Froze ${qualCount} qualifier(s) for ${this.venue}`);
    this.persist();
    this.broadcastUpdate();
    return { ok: true, snapshot: this.getPublicSnapshot() };
  }

  public checkIn(rec: PlayerRecord, rawCode: string): LeagueActionResult {
    const nowMs = this.nowFn();
    this.tick(nowMs);
    if (this.state.phase !== 'checkin') {
      return { ok: false, code: 'checkin_closed', message: 'League check-in is not open.' };
    }
    const entry = this.state.players[rec.playerId];
    if (!entry || entry.removed) {
      return { ok: false, code: 'not_qualified', message: 'You are not on the league qualifier list.' };
    }
    if (entry.checkedIn) {
      return { ok: true, playerId: rec.playerId, snapshot: this.getPublicSnapshot() };
    }
    if (rawCode.trim().toUpperCase() !== this.venueCode) {
      return { ok: false, code: 'invalid_venue_code', message: 'Invalid venue check-in code.' };
    }
    entry.checkedIn = true;
    entry.checkedInAt = nowMs;
    this.persist();
    this.broadcastUpdate();
    return { ok: true, playerId: rec.playerId, snapshot: this.getPublicSnapshot() };
  }

  public addLatePlayer(playerId: string, actor = 'organiser'): LeagueActionResult {
    const nowMs = this.nowFn();
    if (this.state.phase !== 'checkin' && this.state.phase !== 'team_select') {
      return { ok: false, code: 'draw_locked', message: 'Cannot add players after the draw is locked.' };
    }
    const rec = this.store.getPlayer(playerId);
    if (!rec) {
      return { ok: false, code: 'player_not_found', message: 'Player not found.' };
    }
    const entry = this.ensureEntry(rec, { addedLate: true });
    entry.removed = false;
    entry.addedLate = true;
    entry.checkedIn = true;
    entry.checkedInAt = nowMs;
    entry.notice = `Qualified: go to ${this.venue}`;
    this.sendToPlayerFn(rec.playerId, { type: 'notice', text: entry.notice, level: 'info' });
    this.logAudit('add_late_player', actor, `Added late player ${rec.name} (${rec.playerId})`);
    this.persist();
    this.broadcastUpdate();
    return { ok: true, playerId: rec.playerId, snapshot: this.getPublicSnapshot() };
  }

  public addNextBest(actor = 'organiser'): LeagueActionResult {
    const nowMs = this.nowFn();
    if (this.state.phase !== 'checkin' && this.state.phase !== 'team_select') {
      return { ok: false, code: 'draw_locked', message: 'Cannot add next best after the draw.' };
    }
    const candidates = Array.from(this.store.getAllPlayers())
      .filter((rec) => {
        const entry = this.state.players[rec.playerId];
        return !entry || entry.removed;
      })
      .sort((a, b) => {
        if (a.badges.length !== b.badges.length) return b.badges.length - a.badges.length;
        const aLast = lastBadgeAtOf(a) ?? Number.MAX_SAFE_INTEGER;
        const bLast = lastBadgeAtOf(b) ?? Number.MAX_SAFE_INTEGER;
        if (aLast !== bLast) return aLast - bLast;
        return a.playerId.localeCompare(b.playerId);
      });

    const chosen = candidates[0];
    if (!chosen) {
      return { ok: false, code: 'no_candidates', message: 'No remaining players to add.' };
    }
    const entry = this.ensureEntry(chosen, { addedAsNextBest: true });
    entry.removed = false;
    entry.addedAsNextBest = true;
    entry.checkedIn = true;
    entry.checkedInAt = nowMs;
    entry.badgeCount = chosen.badges.length;
    entry.lastBadgeAt = lastBadgeAtOf(chosen);
    entry.notice = `Qualified: go to ${this.venue}`;
    this.sendToPlayerFn(chosen.playerId, { type: 'notice', text: entry.notice, level: 'info' });
    this.logAudit(
      'add_next_best',
      actor,
      `Added next best ${chosen.name} (${chosen.badges.length} badges)`
    );
    this.persist();
    this.broadcastUpdate();
    return { ok: true, playerId: chosen.playerId, snapshot: this.getPublicSnapshot() };
  }

  public openTeamSelect(actor = 'organiser'): LeagueActionResult {
    const nowMs = this.nowFn();
    if (this.state.phase !== 'checkin') {
      return { ok: false, code: 'invalid_phase', message: 'Team selection can only open from check-in.' };
    }
    // Leave check-in no-shows out of team selection.
    let kept = 0;
    for (const entry of Object.values(this.state.players)) {
      if (entry.checkedIn && !entry.removed) kept += 1;
    }
    this.state.phase = 'team_select';
    this.state.teamLockEndsAt = nowMs + this.teamLockMs;
    this.logAudit('open_team_select', actor, `Opened team lock for ${kept} checked-in player(s)`);
    this.persist();
    this.broadcastUpdate();
    return { ok: true, snapshot: this.getPublicSnapshot() };
  }

  private lockNormalizedTeam(entry: InternalLeaguePlayer, rawMons: MonInstance[], nowMs: number): void {
    const normalized = normalizeTeamForPvp(this.db, rawMons, this.leagueLevel);
    entry.lockedTeam = structuredClone(normalized);
    entry.teamLocked = true;
    entry.teamLockedAt = nowMs;
    entry.teamCount = normalized.length;
  }

  private autoLockHighestLevels(entry: InternalLeaguePlayer, nowMs: number): void {
    if (entry.teamLocked) return;
    const rec = this.store.getPlayer(entry.playerId);
    const pool = buildPlayerPool(rec);
    pool.sort((a, b) => {
      if (a.mon.level !== b.mon.level) return b.mon.level - a.mon.level;
      if (a.pick.source !== b.pick.source) return a.pick.source === 'party' ? -1 : 1;
      return a.pick.idx - b.pick.idx;
    });
    const chosen = pool.slice(0, this.teamSize).map((x) => x.mon);
    this.lockNormalizedTeam(entry, chosen, nowMs);
  }

  public lockTeam(
    rec: PlayerRecord,
    picks: LeagueTeamPick[]
  ): LeagueActionResult {
    const nowMs = this.nowFn();
    const entry = this.state.players[rec.playerId];
    if (entry?.teamLocked) {
      return { ok: false, code: 'team_locked', message: 'Your league team is already locked.' };
    }
    if (this.state.phase !== 'team_select') {
      return { ok: false, code: 'team_locked', message: 'League team selection is closed.' };
    }
    if (!entry || !entry.checkedIn || entry.removed) {
      return { ok: false, code: 'not_checked_in', message: 'Only checked-in players can lock a team.' };
    }

    const pool = buildPlayerPool(rec);
    const required = Math.min(this.teamSize, pool.length);
    if (required === 0) {
      return { ok: false, code: 'no_creatures', message: 'You need at least one creature to enter.' };
    }

    const seen = new Set<string>();
    const chosenMons: MonInstance[] = [];
    for (const p of picks) {
      const key = `${p.source}:${p.idx}`;
      if (seen.has(key)) {
        return { ok: false, code: 'duplicate_pick', message: 'Pick distinct creatures from your party or box.' };
      }
      seen.add(key);
      const found = p.source === 'party' ? rec.state?.party[p.idx] : rec.state?.pcBox?.[p.idx];
      if (!found) {
        return { ok: false, code: 'invalid_pick', message: 'Selected creature was not found in your party or box.' };
      }
      chosenMons.push(found);
    }

    if (chosenMons.length !== required) {
      return {
        ok: false,
        code: 'invalid_team_size',
        message: `Choose exactly ${required} distinct creature(s) from your party or box.`,
      };
    }

    this.lockNormalizedTeam(entry, chosenMons, nowMs);

    const activeCheckedIn = Object.values(this.state.players).filter((p) => p.checkedIn && !p.removed);
    if (activeCheckedIn.length > 0 && activeCheckedIn.every((p) => p.teamLocked)) {
      return this.drawBracket('system');
    }

    this.persist();
    this.broadcastUpdate();
    return { ok: true, playerId: rec.playerId, snapshot: this.getPublicSnapshot() };
  }

  public drawBracket(actor = 'organiser'): LeagueActionResult {
    const nowMs = this.nowFn();
    if (this.state.phase !== 'checkin' && this.state.phase !== 'team_select') {
      return { ok: false, code: 'invalid_phase', message: 'Draw can only happen before rounds begin.' };
    }

    const active = Object.values(this.state.players)
      .filter((p) => p.checkedIn && !p.removed)
      .sort((a, b) => {
        const qa = a.qualifiedAt ?? Number.MAX_SAFE_INTEGER;
        const qb = b.qualifiedAt ?? Number.MAX_SAFE_INTEGER;
        if (qa !== qb) return qa - qb;
        if (a.badgeCount !== b.badgeCount) return b.badgeCount - a.badgeCount;
        const la = a.lastBadgeAt ?? Number.MAX_SAFE_INTEGER;
        const lb = b.lastBadgeAt ?? Number.MAX_SAFE_INTEGER;
        if (la !== lb) return la - lb;
        return a.playerId.localeCompare(b.playerId);
      });

    if (active.length === 0) {
      return { ok: false, code: 'no_players', message: 'No checked-in players to draw.' };
    }

    for (let i = 0; i < active.length; i += 1) {
      const p = active[i]!;
      p.seed = i + 1;
      if (!p.teamLocked) {
        this.autoLockHighestLevels(p, nowMs);
      }
    }

    if (active.length === 1) {
      const sole = active[0]!;
      this.state.bracketSize = 1;
      this.state.totalRounds = 0;
      this.state.currentRound = 0;
      this.state.matches = [];
      this.state.soleQualifier = true;
      this.state.championId = sole.playerId;
      this.state.championName = sole.name;
      this.state.phase = 'complete';
      sole.finalRank = 1;
      this.logAudit('draw_bracket', actor, `Sole qualifier champion: ${sole.name}`);
      this.persist();
      this.broadcastUpdate();
      return { ok: true, snapshot: this.getPublicSnapshot() };
    }

    const built = buildBracketMatches(
      active.map((p) => ({ playerId: p.playerId, name: p.name, seed: p.seed! }))
    );
    this.state.bracketSize = built.bracketSize;
    this.state.totalRounds = built.totalRounds;
    this.state.matches = built.matches;
    this.state.currentRound = 1;
    this.state.soleQualifier = false;
    this.state.phase = built.totalRounds === 1 ? 'final_ready' : 'draw_ready';

    this.logAudit(
      'draw_bracket',
      actor,
      `Drew ${active.length}-player bracket (size ${built.bracketSize}, ${built.totalRounds} round(s))`
    );
    this.persist();
    this.broadcastUpdate();
    return { ok: true, snapshot: this.getPublicSnapshot() };
  }

  public startRound(actor = 'organiser'): LeagueActionResult {
    const nowMs = this.nowFn();
    if (this.state.phase !== 'draw_ready' && this.state.phase !== 'final_ready') {
      return { ok: false, code: 'invalid_phase', message: 'No round is ready to start.' };
    }
    const round = this.state.currentRound;
    const roundMatches = this.state.matches.filter((m) => m.round === round);
    if (roundMatches.length === 0) {
      return { ok: false, code: 'no_matches', message: 'No matches found for this round.' };
    }

    this.state.phase = 'round_active';
    this.state.roundEndsAt = this.state.paused ? null : nowMs + this.matchLimitMs;
    this.state.remainingRoundMs = this.state.paused ? this.matchLimitMs : null;

    let started = 0;
    for (const m of roundMatches) {
      if (m.status !== 'pending') continue;
      if (m.playerAId && !m.playerBId) {
        this.finalizeMatch(m, m.playerAId, 'bye', nowMs, false);
        continue;
      }
      if (!m.playerAId && m.playerBId) {
        this.finalizeMatch(m, m.playerBId, 'bye', nowMs, false);
        continue;
      }
      if (!m.playerAId || !m.playerBId) continue;
      this.launchPvpForMatch(m, nowMs);
      started += 1;
    }

    this.logAudit(
      'start_round',
      actor,
      `Started ${getRoundLabel(round, this.state.totalRounds)} (${started} match(es))`
    );
    this.checkRoundCompletion();
    this.persist();
    this.broadcastUpdate();
    return { ok: true, snapshot: this.getPublicSnapshot() };
  }

  private launchPvpForMatch(m: LeagueMatchEntry, nowMs: number): void {
    const pA = m.playerAId ? this.state.players[m.playerAId] : undefined;
    const pB = m.playerBId ? this.state.players[m.playerBId] : undefined;
    if (!pA || !pB) return;
    if (!pA.lockedTeam) this.autoLockHighestLevels(pA, nowMs);
    if (!pB.lockedTeam) this.autoLockHighestLevels(pB, nowMs);
    const recA = this.store.getPlayer(pA.playerId);
    const recB = this.store.getPlayer(pB.playerId);
    const pvpMatchId = this.pvp.startLeagueMatch({
      leagueMatchId: m.matchId,
      playerAId: pA.playerId,
      playerBId: pB.playerId,
      playerAName: pA.name,
      playerBName: pB.name,
      playerAArchetype: recA?.profile.archetype || 'ace',
      playerBArchetype: recB?.profile.archetype || 'ace',
      seedA: pA.seed ?? 9999,
      seedB: pB.seed ?? 9999,
      teamA: structuredClone(pA.lockedTeam ?? []),
      teamB: structuredClone(pB.lockedTeam ?? []),
      matchLimitMs: this.matchLimitMs,
      startPaused: this.state.paused,
    });
    m.pvpMatchId = pvpMatchId;
    m.status = 'active';
    m.startedAt = nowMs;
    m.finishedAt = null;
    m.winnerId = null;
    m.winnerName = null;
    m.winReason = null;
    m.overridden = false;
  }

  private advanceWinnerToNextRound(m: LeagueMatchEntry, winnerId: string): void {
    if (m.round >= this.state.totalRounds) return;
    const parentSlot = Math.floor(m.slot / 2);
    const parent = this.state.matches.find((x) => x.round === m.round + 1 && x.slot === parentSlot);
    if (!parent) return;
    const winner = this.state.players[winnerId];
    if (m.slot % 2 === 0) {
      parent.playerAId = winnerId;
      parent.playerAName = winner?.name ?? winnerId;
      parent.seedA = winner?.seed ?? null;
    } else {
      parent.playerBId = winnerId;
      parent.playerBName = winner?.name ?? winnerId;
      parent.seedB = winner?.seed ?? null;
    }
  }

  private finalizeMatch(
    m: LeagueMatchEntry,
    winnerId: string,
    reason: string,
    nowMs: number,
    overridden: boolean
  ): void {
    const winner = this.state.players[winnerId];
    const loserId = m.playerAId === winnerId ? m.playerBId : m.playerAId;
    const loser = loserId ? this.state.players[loserId] : undefined;

    m.status = reason === 'bye' ? 'bye' : 'finished';
    m.winnerId = winnerId;
    m.winnerName = winner?.name ?? winnerId;
    m.winReason = reason;
    m.finishedAt = nowMs;
    m.pvpMatchId = null;
    m.overridden = overridden;

    if (loser) {
      loser.eliminatedRound = m.round;
    }
    this.advanceWinnerToNextRound(m, winnerId);
  }

  private resolveSeedWinner(playerAId: string, playerBId: string): string {
    const sA = this.state.players[playerAId]?.seed ?? Number.MAX_SAFE_INTEGER;
    const sB = this.state.players[playerBId]?.seed ?? Number.MAX_SAFE_INTEGER;
    return sA <= sB ? playerAId : playerBId;
  }

  private checkRoundCompletion(): void {
    if (this.state.phase !== 'round_active') return;
    const roundMatches = this.state.matches.filter((m) => m.round === this.state.currentRound);
    if (roundMatches.length === 0) return;
    if (!roundMatches.every((m) => m.status === 'finished' || m.status === 'bye')) return;

    this.state.roundEndsAt = null;
    this.state.remainingRoundMs = null;

    if (this.state.currentRound >= this.state.totalRounds) {
      const finalMatch = roundMatches[0]!;
      this.state.championId = finalMatch.winnerId;
      this.state.championName = finalMatch.winnerName;
      this.state.phase = 'complete';
      const standings = this.computeStandings();
      for (const s of standings) {
        const p = this.state.players[s.playerId];
        if (p) p.finalRank = s.rank;
      }
      return;
    }

    const nextRound = this.state.currentRound + 1;
    this.state.currentRound = nextRound;
    this.state.phase = nextRound === this.state.totalRounds ? 'final_ready' : 'draw_ready';
  }

  public handlePvpMatchEvent(
    leagueMatchId: string,
    event: 'turn' | 'switch' | 'state' | 'finish',
    payload?: LeagueMatchEventPayload
  ): void {
    const m = this.state.matches.find((x) => x.matchId === leagueMatchId);
    if (!m) return;

    if (event !== 'finish') {
      this.broadcastUpdate();
      return;
    }

    if (m.status === 'finished' || m.status === 'bye') return;
    if (m.pvpMatchId) {
      const oldPvp = m.pvpMatchId;
      m.pvpMatchId = null;
      this.pvp.cancelMatch(oldPvp, 'Match resolved.');
    }

    const nowMs = this.nowFn();
    const winnerSide = payload?.winnerSide ?? 'draw';
    const baseReason = payload?.reason ?? 'ko';
    let winnerId: string;
    let reason = baseReason;

    if (winnerSide === 'me' && m.playerAId) {
      winnerId = m.playerAId;
    } else if (winnerSide === 'peer' && m.playerBId) {
      winnerId = m.playerBId;
    } else if (m.playerAId && m.playerBId) {
      winnerId = this.resolveSeedWinner(m.playerAId, m.playerBId);
      reason = baseReason === 'double_ko' ? 'double_ko_seed' : `${baseReason}_seed`;
    } else {
      winnerId = m.playerAId ?? m.playerBId ?? '';
    }

    this.finalizeMatch(m, winnerId, reason, nowMs, false);
    this.checkRoundCompletion();
    this.persist();
    this.broadcastUpdate();
  }

  public setMatchWinner(matchId: string, winnerId: string, actor = 'organiser'): LeagueActionResult {
    const nowMs = this.nowFn();
    const m = this.state.matches.find((x) => x.matchId === matchId);
    if (!m) return { ok: false, code: 'match_not_found', message: 'Match not found.' };
    if (winnerId !== m.playerAId && winnerId !== m.playerBId) {
      return { ok: false, code: 'invalid_winner', message: 'Winner must be a participant in this match.' };
    }
    if (m.pvpMatchId) {
      const side: 'me' | 'peer' = winnerId === m.playerAId ? 'me' : 'peer';
      const oldPvp = m.pvpMatchId;
      m.pvpMatchId = null;
      this.pvp.forceFinishMatch(oldPvp, side, 'organiser_override');
    }

    this.finalizeMatch(m, winnerId, 'organiser_override', nowMs, true);
    this.checkRoundCompletion();
    this.logAudit(
      'set_winner',
      actor,
      `Set winner of ${m.matchId} to ${this.state.players[winnerId]?.name ?? winnerId}`
    );
    this.persist();
    this.broadcastUpdate();
    return { ok: true, snapshot: this.getPublicSnapshot() };
  }

  public restartMatch(matchId: string, actor = 'organiser'): LeagueActionResult {
    const nowMs = this.nowFn();
    const m = this.state.matches.find((x) => x.matchId === matchId);
    if (!m) return { ok: false, code: 'match_not_found', message: 'Match not found.' };
    if (!m.playerAId || !m.playerBId) {
      return { ok: false, code: 'cannot_restart_bye', message: 'Cannot restart a bye match.' };
    }

    // Refuse restart only if the parent match in the next round already started or finished.
    if (m.round < this.state.totalRounds) {
      const parent = this.state.matches.find(
        (x) => x.round === m.round + 1 && x.slot === Math.floor(m.slot / 2)
      );
      if (parent && parent.status !== 'pending') {
        return {
          ok: false,
          code: 'next_round_started',
          message: 'Cannot restart match after next round match has started.',
        };
      }
      if (parent) {
        if (m.slot % 2 === 0) {
          parent.playerAId = null;
          parent.playerAName = null;
          parent.seedA = null;
        } else {
          parent.playerBId = null;
          parent.playerBName = null;
          parent.seedB = null;
        }
      }
    }

    if (m.pvpMatchId) {
      const oldPvp = m.pvpMatchId;
      m.pvpMatchId = null;
      this.pvp.cancelMatch(oldPvp, 'Match restarted by organiser.');
    }

    for (const pid of [m.playerAId, m.playerBId]) {
      const p = this.state.players[pid];
      if (p) {
        p.eliminatedRound = null;
        p.finalRank = null;
      }
    }
    this.state.championId = null;
    this.state.championName = null;
    this.state.currentRound = m.round;
    this.state.phase = 'round_active';
    this.state.roundEndsAt = this.state.paused ? null : nowMs + this.matchLimitMs;
    this.state.remainingRoundMs = this.state.paused ? this.matchLimitMs : null;

    this.launchPvpForMatch(m, nowMs);
    this.logAudit('restart_match', actor, `Restarted ${m.matchId} (${m.playerAName} vs ${m.playerBName})`);
    this.persist();
    this.broadcastUpdate();
    return { ok: true, snapshot: this.getPublicSnapshot() };
  }

  public removePlayer(playerId: string, actor = 'organiser'): LeagueActionResult {
    const nowMs = this.nowFn();
    const p = this.state.players[playerId];
    if (!p) return { ok: false, code: 'player_not_found', message: 'Player is not in the league.' };
    p.removed = true;
    p.checkedIn = false;

    const activeMatch = this.state.matches.find(
      (m) =>
        (m.status === 'active' || m.status === 'pending') &&
        (m.playerAId === playerId || m.playerBId === playerId)
    );
    if (activeMatch) {
      const oppId = activeMatch.playerAId === playerId ? activeMatch.playerBId : activeMatch.playerAId;
      if (activeMatch.pvpMatchId) {
        const oldPvp = activeMatch.pvpMatchId;
        activeMatch.pvpMatchId = null;
        const side: 'me' | 'peer' | 'draw' = oppId ? (oppId === activeMatch.playerAId ? 'me' : 'peer') : 'draw';
        this.pvp.forceFinishMatch(oldPvp, side, 'player_removed');
      }
      if (oppId) {
        this.finalizeMatch(activeMatch, oppId, 'player_removed', nowMs, true);
        this.checkRoundCompletion();
      }
    }

    this.logAudit('remove_player', actor, `Removed ${p.name} (${p.playerId})`);
    this.persist();
    this.broadcastUpdate();
    return { ok: true, snapshot: this.getPublicSnapshot() };
  }

  public pause(actor = 'organiser', reason = 'Paused by organiser'): LeagueActionResult {
    const nowMs = this.nowFn();
    if (this.state.paused) {
      return { ok: true, snapshot: this.getPublicSnapshot() };
    }
    this.state.paused = true;
    this.state.pauseReason = reason;
    this.state.pausedAt = nowMs;
    if (this.state.roundEndsAt !== null) {
      this.state.remainingRoundMs = Math.max(1000, this.state.roundEndsAt - nowMs);
      this.state.roundEndsAt = null;
    }
    for (const m of this.state.matches) {
      if (m.status === 'active' && m.pvpMatchId) {
        this.pvp.pauseMatch(m.pvpMatchId);
      }
    }
    this.logAudit('pause', actor, reason);
    this.persist();
    this.broadcastUpdate();
    return { ok: true, snapshot: this.getPublicSnapshot() };
  }

  public resume(actor = 'organiser'): LeagueActionResult {
    const nowMs = this.nowFn();
    if (!this.state.paused) {
      return { ok: true, snapshot: this.getPublicSnapshot() };
    }
    const pausedMs = this.state.pausedAt ? Math.max(0, nowMs - this.state.pausedAt) : 0;
    this.state.paused = false;
    this.state.pauseReason = null;
    this.state.pausedAt = null;

    if (this.state.phase === 'checkin' && this.state.checkInEndsAt !== null) {
      this.state.checkInEndsAt += pausedMs;
    }
    if (this.state.phase === 'team_select' && this.state.teamLockEndsAt !== null) {
      this.state.teamLockEndsAt += pausedMs;
    }
    if (this.state.phase === 'round_active' && this.state.remainingRoundMs !== null) {
      this.state.roundEndsAt = nowMs + this.state.remainingRoundMs;
      this.state.remainingRoundMs = null;
    }
    for (const m of this.state.matches) {
      if (m.status === 'active' && m.pvpMatchId) {
        this.pvp.resumeMatch(m.pvpMatchId);
      }
    }
    this.logAudit('resume', actor, 'Resumed league');
    this.persist();
    this.broadcastUpdate();
    return { ok: true, snapshot: this.getPublicSnapshot() };
  }

  public tick(nowMs = this.nowFn()): void {
    if (this.state.paused) return;

    if (this.state.phase === 'checkin' && this.state.checkInEndsAt !== null && nowMs >= this.state.checkInEndsAt) {
      this.openTeamSelect('system');
      return;
    }

    if (this.state.phase === 'team_select' && this.state.teamLockEndsAt !== null && nowMs >= this.state.teamLockEndsAt) {
      const active = Object.values(this.state.players).filter((p) => p.checkedIn && !p.removed);
      for (const p of active) {
        if (!p.teamLocked) this.autoLockHighestLevels(p, nowMs);
      }
      if (active.length > 0) {
        this.drawBracket('system');
      } else {
        this.persist();
        this.broadcastUpdate();
      }
    }
  }
}
