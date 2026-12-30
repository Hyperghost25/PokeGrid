import crypto from 'node:crypto';
import type { FireRedDatabase, MonInstance } from '../client/src/data/fireredTypes.ts';
import { getUsableMoveIndices } from '../client/src/core/battleAI.ts';
import type { BattleVisualEvent } from '../client/src/core/battleEvents.ts';
import {
  applyPvpForcedSwitchDetailed,
  createPvpSession,
  flipVisualEventsForPeer,
  normalizeTeamForPvp,
  resolvePvpTurn,
  type PvpAction,
  type PvpSessionState,
} from '../client/src/pvp/pvpSession.ts';
import type {
  ClientPvpAction,
  EventConfig,
  LeagueMatchLiveSnapshot,
  LeagueMonSummary,
  PersistedPvpMatch,
  PlayerRecord,
  ServerMessage,
} from '../shared/protocol.ts';
import type { JsonStore } from './store.ts';

const INFINITE_WEATHER_SENTINEL = -1;

interface PendingChallenge {
  challengeId: string;
  fromPlayerId: string;
  toPlayerId: string;
  createdAt: number;
  expiresAt: number;
}

interface InternalPvpMatch {
  matchId: string;
  kind: 'casual' | 'league';
  leagueMatchId: string | null;
  seedA: number | null;
  seedB: number | null;
  phase: 'team_select' | 'battle' | 'finished';
  playerAId: string;
  playerBId: string;
  playerAName: string;
  playerBName: string;
  playerAArchetype: string;
  playerBArchetype: string;
  seed: number;
  battleLevel: number;
  requiredCountA: number;
  requiredCountB: number;
  poolA: MonInstance[];
  poolB: MonInstance[];
  chosenA: number[] | null;
  chosenB: number[] | null;
  session: PvpSessionState | null;
  pendingActionA: PvpAction | null;
  pendingActionB: PvpAction | null;
  deadlineAt: number | null;
  remainingTurnMs: number | null;
  matchEndsAt: number | null;
  remainingMatchMs: number | null;
  paused: boolean;
  adminPaused: boolean;
  disconnectedA: number | null;
  disconnectedB: number | null;
  reconnectDeadlineAt: number | null;
}

export interface LeagueMatchEventPayload {
  winnerSide?: 'me' | 'peer' | 'draw';
  reason?: string;
}

export interface PvpManagerOptions {
  db: FireRedDatabase;
  config: EventConfig;
  store: JsonStore;
  now: () => number;
  sendToPlayer: (playerId: string, msg: ServerMessage) => void;
  isPlayerOnline: (playerId: string) => boolean;
  isInGym: (playerId: string) => boolean;
  getPlayerRecord: (playerId: string) => PlayerRecord | undefined;
  onLeagueMatchEvent?: (
    leagueMatchId: string,
    event: 'turn' | 'switch' | 'state' | 'finish',
    payload?: LeagueMatchEventPayload
  ) => void;
}

export interface StartLeagueMatchOptions {
  leagueMatchId: string;
  playerAId: string;
  playerBId: string;
  playerAName: string;
  playerBName: string;
  playerAArchetype: string;
  playerBArchetype: string;
  seedA: number;
  seedB: number;
  teamA: MonInstance[];
  teamB: MonInstance[];
  matchLimitMs: number;
  startPaused?: boolean;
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

function totalHpPct(party: MonInstance[]): number {
  if (party.length === 0) return 0;
  const sum = party.reduce((acc, m) => acc + (m.maxHp > 0 ? Math.max(0, m.hp) / m.maxHp : 0), 0);
  return Math.round((sum / party.length) * 100);
}

function computeTimeLimitOutcome(
  partyA: MonInstance[],
  partyB: MonInstance[],
  seedA: number | null,
  seedB: number | null
): { winnerSide: 'me' | 'peer' | 'draw'; reason: string } {
  const aliveA = countAlive(partyA);
  const aliveB = countAlive(partyB);
  if (aliveA > aliveB) return { winnerSide: 'me', reason: 'time_limit_alive' };
  if (aliveB > aliveA) return { winnerSide: 'peer', reason: 'time_limit_alive' };

  const pctA = partyA.reduce((acc, m) => acc + (m.maxHp > 0 ? Math.max(0, m.hp) / m.maxHp : 0), 0);
  const pctB = partyB.reduce((acc, m) => acc + (m.maxHp > 0 ? Math.max(0, m.hp) / m.maxHp : 0), 0);
  if (Math.abs(pctA - pctB) > 1e-9) {
    return { winnerSide: pctA > pctB ? 'me' : 'peer', reason: 'time_limit_hp' };
  }

  if (seedA !== null && seedB !== null) {
    return { winnerSide: seedA <= seedB ? 'me' : 'peer', reason: 'time_limit_seed' };
  }
  return { winnerSide: 'draw', reason: 'time_limit_draw' };
}

function flipWinner(w: 'me' | 'peer' | 'draw' | null): 'me' | 'peer' | 'draw' | null {
  if (w === 'me') return 'peer';
  if (w === 'peer') return 'me';
  return w;
}

function countAlive(party: MonInstance[]): number {
  return party.reduce((acc, m) => acc + (m.hp > 0 ? 1 : 0), 0);
}

function serializeMatch(m: InternalPvpMatch): PersistedPvpMatch {
  const sessionCopy = m.session
    ? {
        ...structuredClone(m.session),
        field: {
          ...structuredClone(m.session.field),
          weatherTurns: Number.isFinite(m.session.field.weatherTurns)
            ? m.session.field.weatherTurns
            : INFINITE_WEATHER_SENTINEL,
        },
      }
    : null;
  return {
    matchId: m.matchId,
    kind: m.kind,
    leagueMatchId: m.leagueMatchId,
    seedA: m.seedA,
    seedB: m.seedB,
    phase: m.phase,
    playerAId: m.playerAId,
    playerBId: m.playerBId,
    playerAName: m.playerAName,
    playerBName: m.playerBName,
    playerAArchetype: m.playerAArchetype,
    playerBArchetype: m.playerBArchetype,
    seed: m.seed,
    battleLevel: m.battleLevel,
    requiredCountA: m.requiredCountA,
    requiredCountB: m.requiredCountB,
    poolA: structuredClone(m.poolA),
    poolB: structuredClone(m.poolB),
    chosenA: m.chosenA ? [...m.chosenA] : null,
    chosenB: m.chosenB ? [...m.chosenB] : null,
    session: sessionCopy,
    pendingActionA: m.pendingActionA ? { ...m.pendingActionA } : null,
    pendingActionB: m.pendingActionB ? { ...m.pendingActionB } : null,
    deadlineAt: m.deadlineAt,
    remainingTurnMs: m.remainingTurnMs,
    matchEndsAt: m.matchEndsAt,
    remainingMatchMs: m.remainingMatchMs,
    paused: m.paused,
    adminPaused: m.adminPaused,
    disconnectedA: m.disconnectedA,
    disconnectedB: m.disconnectedB,
    reconnectDeadlineAt: m.reconnectDeadlineAt,
  };
}

function deserializeMatch(raw: PersistedPvpMatch, nowMs: number, reconnectSec: number): InternalPvpMatch | null {
  if (raw.phase === 'finished') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.matchId !== 'string' || typeof r.playerAId !== 'string' || typeof r.playerBId !== 'string') {
    return null;
  }
  const sessionRaw = r.session as PvpSessionState | null | undefined;
  let session: PvpSessionState | null = null;
  if (sessionRaw && typeof sessionRaw === 'object') {
    session = structuredClone(sessionRaw);
    if (session.field && session.field.weatherTurns === INFINITE_WEATHER_SENTINEL) {
      session.field.weatherTurns = Number.POSITIVE_INFINITY;
    }
  }
  const adminPaused = Boolean(r.adminPaused);
  const nowPaused = true;
  const savedDeadline = typeof r.deadlineAt === 'number' ? r.deadlineAt : null;
  const savedRemaining = typeof r.remainingTurnMs === 'number' ? r.remainingTurnMs : null;
  const remainingTurnMs =
    savedRemaining !== null
      ? savedRemaining
      : savedDeadline !== null
        ? Math.max(1000, savedDeadline - nowMs)
        : null;
  const savedMatchEndsAt = typeof r.matchEndsAt === 'number' ? r.matchEndsAt : null;
  const savedRemainingMatchMs = typeof r.remainingMatchMs === 'number' ? r.remainingMatchMs : null;
  const remainingMatchMs =
    savedRemainingMatchMs !== null
      ? savedRemainingMatchMs
      : savedMatchEndsAt !== null
        ? Math.max(1000, savedMatchEndsAt - nowMs)
        : null;

  return {
    matchId: r.matchId,
    kind: r.kind === 'league' ? 'league' : 'casual',
    leagueMatchId: typeof r.leagueMatchId === 'string' ? r.leagueMatchId : null,
    seedA: typeof r.seedA === 'number' ? r.seedA : null,
    seedB: typeof r.seedB === 'number' ? r.seedB : null,
    phase: r.phase === 'team_select' ? 'team_select' : 'battle',
    playerAId: r.playerAId,
    playerBId: r.playerBId,
    playerAName: typeof r.playerAName === 'string' ? r.playerAName : r.playerAId,
    playerBName: typeof r.playerBName === 'string' ? r.playerBName : r.playerBId,
    playerAArchetype: typeof r.playerAArchetype === 'string' ? r.playerAArchetype : 'ace',
    playerBArchetype: typeof r.playerBArchetype === 'string' ? r.playerBArchetype : 'ace',
    seed: typeof r.seed === 'number' ? r.seed : crypto.randomInt(1, 0x7fffffff),
    battleLevel: typeof r.battleLevel === 'number' ? r.battleLevel : 30,
    requiredCountA: typeof r.requiredCountA === 'number' ? r.requiredCountA : 1,
    requiredCountB: typeof r.requiredCountB === 'number' ? r.requiredCountB : 1,
    poolA: Array.isArray(r.poolA) ? structuredClone(r.poolA as MonInstance[]) : [],
    poolB: Array.isArray(r.poolB) ? structuredClone(r.poolB as MonInstance[]) : [],
    chosenA: Array.isArray(r.chosenA) ? (r.chosenA as number[]) : null,
    chosenB: Array.isArray(r.chosenB) ? (r.chosenB as number[]) : null,
    session,
    pendingActionA: (r.pendingActionA as PvpAction | null) ?? null,
    pendingActionB: (r.pendingActionB as PvpAction | null) ?? null,
    deadlineAt: null,
    remainingTurnMs,
    matchEndsAt: null,
    remainingMatchMs,
    paused: nowPaused,
    adminPaused,
    disconnectedA: nowMs,
    disconnectedB: nowMs,
    reconnectDeadlineAt: adminPaused ? null : nowMs + reconnectSec * 1000,
  };
}

export class PvpManager {
  private readonly opts: PvpManagerOptions;
  private readonly challenges = new Map<string, PendingChallenge>();
  private readonly matches = new Map<string, InternalPvpMatch>();
  private readonly playerToMatch = new Map<string, string>();
  private readonly playerToChallenge = new Map<string, string>();

  constructor(opts: PvpManagerOptions) {
    this.opts = opts;
    this.restoreFromStore();
  }

  private get challengeRadius(): number {
    return this.opts.config.pvpChallengeRadiusTiles ?? 3;
  }

  private get acceptMs(): number {
    return (this.opts.config.pvpAcceptSec ?? 20) * 1000;
  }

  private get teamSelectMs(): number {
    return (this.opts.config.pvpTeamSelectSec ?? 20) * 1000;
  }

  private get turnSec(): number {
    return this.opts.config.turnSec ?? 30;
  }

  private get turnMs(): number {
    return this.turnSec * 1000;
  }

  private get reconnectSec(): number {
    return this.opts.config.reconnectSec ?? 60;
  }

  private get reconnectMs(): number {
    return this.reconnectSec * 1000;
  }

  private get battleLevel(): number {
    return this.opts.config.leagueLevel ?? 30;
  }

  private get teamSize(): number {
    return this.opts.config.leagueTeamSize ?? 3;
  }

  private restoreFromStore(): void {
    const nowMs = this.opts.now();
    for (const raw of this.opts.store.getAllPvpMatches()) {
      const m = deserializeMatch(raw, nowMs, this.reconnectSec);
      if (!m) {
        this.opts.store.deletePvpMatch(raw.matchId);
        continue;
      }
      this.matches.set(m.matchId, m);
      this.playerToMatch.set(m.playerAId, m.matchId);
      this.playerToMatch.set(m.playerBId, m.matchId);
    }
  }

  private persistMatch(m: InternalPvpMatch): void {
    this.opts.store.setPvpMatch(serializeMatch(m));
    this.opts.store.saveNow();
  }

  private finishAndRemoveMatch(
    m: InternalPvpMatch,
    leagueOutcome?: { winnerSide: 'me' | 'peer' | 'draw'; reason?: string }
  ): void {
    m.phase = 'finished';
    this.matches.delete(m.matchId);
    this.playerToMatch.delete(m.playerAId);
    this.playerToMatch.delete(m.playerBId);
    this.opts.store.deletePvpMatch(m.matchId);
    this.opts.store.saveNow();
    if (m.kind === 'league' && m.leagueMatchId && leagueOutcome) {
      this.opts.onLeagueMatchEvent?.(m.leagueMatchId, 'finish', leagueOutcome);
    }
  }

  public startLeagueMatch(opts: StartLeagueMatchOptions): string {
    const nowMs = this.opts.now();
    // Clean up any casual challenge or casual match involving either participant.
    for (const pid of [opts.playerAId, opts.playerBId]) {
      const chId = this.playerToChallenge.get(pid);
      if (chId) {
        const ch = this.challenges.get(chId);
        if (ch) {
          this.clearChallenge(ch);
          const otherId = ch.fromPlayerId === pid ? ch.toPlayerId : ch.fromPlayerId;
          this.opts.sendToPlayer(otherId, {
            type: 'pvp_state',
            matchId: chId,
            status: 'cancelled',
            text: 'Challenge cancelled for league round.',
          });
        }
      }
      const existingMatchId = this.playerToMatch.get(pid);
      if (existingMatchId) {
        const existing = this.matches.get(existingMatchId);
        if (existing) {
          this.cancelMatch(existingMatchId, 'Replaced by league match.');
        }
      }
    }

    const matchId = `lg-${opts.leagueMatchId}-${crypto.randomBytes(4).toString('hex')}`;
    const seed = crypto.randomInt(1, 0x7fffffff);
    const teamA = structuredClone(opts.teamA);
    const teamB = structuredClone(opts.teamB);
    const session = createPvpSession(
      seed,
      { name: opts.playerAName, archetype: opts.playerAArchetype },
      teamA,
      { name: opts.playerBName, archetype: opts.playerBArchetype },
      teamB
    );
    const startPaused = Boolean(opts.startPaused);
    const match: InternalPvpMatch = {
      matchId,
      kind: 'league',
      leagueMatchId: opts.leagueMatchId,
      seedA: opts.seedA,
      seedB: opts.seedB,
      phase: 'battle',
      playerAId: opts.playerAId,
      playerBId: opts.playerBId,
      playerAName: opts.playerAName,
      playerBName: opts.playerBName,
      playerAArchetype: opts.playerAArchetype,
      playerBArchetype: opts.playerBArchetype,
      seed,
      battleLevel: this.battleLevel,
      requiredCountA: teamA.length,
      requiredCountB: teamB.length,
      poolA: structuredClone(teamA),
      poolB: structuredClone(teamB),
      chosenA: teamA.map((_, i) => i),
      chosenB: teamB.map((_, i) => i),
      session,
      pendingActionA: null,
      pendingActionB: null,
      deadlineAt: startPaused ? null : nowMs + this.turnMs,
      remainingTurnMs: startPaused ? this.turnMs : null,
      matchEndsAt: startPaused ? null : nowMs + opts.matchLimitMs,
      remainingMatchMs: startPaused ? opts.matchLimitMs : null,
      paused: startPaused,
      adminPaused: startPaused,
      disconnectedA: null,
      disconnectedB: null,
      reconnectDeadlineAt: null,
    };

    this.matches.set(matchId, match);
    this.playerToMatch.set(match.playerAId, matchId);
    this.playerToMatch.set(match.playerBId, matchId);
    this.persistMatch(match);

    this.sendMatchStartTo(match, 'me', false);
    this.sendMatchStartTo(match, 'peer', false);
    return matchId;
  }

  public pauseMatch(matchId: string): boolean {
    const nowMs = this.opts.now();
    const m = this.matches.get(matchId);
    if (!m || m.phase === 'finished') return false;
    if (!m.adminPaused) {
      m.adminPaused = true;
      if (!m.paused) {
        m.paused = true;
        m.remainingTurnMs = m.deadlineAt !== null ? Math.max(1000, m.deadlineAt - nowMs) : this.turnMs;
        m.deadlineAt = null;
        if (m.matchEndsAt !== null) {
          m.remainingMatchMs = Math.max(1000, m.matchEndsAt - nowMs);
          m.matchEndsAt = null;
        }
      }
      this.persistMatch(m);
      for (const pid of [m.playerAId, m.playerBId]) {
        this.opts.sendToPlayer(pid, {
          type: 'pvp_state',
          matchId: m.matchId,
          status: 'paused',
          text: 'Match paused by organiser.',
        });
      }
    }
    return true;
  }

  public resumeMatch(matchId: string): boolean {
    const nowMs = this.opts.now();
    const m = this.matches.get(matchId);
    if (!m || m.phase === 'finished') return false;
    if (!m.adminPaused) return true;
    m.adminPaused = false;
    if (m.disconnectedA === null && m.disconnectedB === null) {
      m.paused = false;
      m.reconnectDeadlineAt = null;
      m.deadlineAt = nowMs + (m.remainingTurnMs ?? this.turnMs);
      m.remainingTurnMs = null;
      if (m.remainingMatchMs !== null) {
        m.matchEndsAt = nowMs + m.remainingMatchMs;
        m.remainingMatchMs = null;
      }
      for (const pid of [m.playerAId, m.playerBId]) {
        this.opts.sendToPlayer(pid, {
          type: 'pvp_state',
          matchId: m.matchId,
          status: 'resumed',
          text: 'Match resumed by organiser.',
          deadlineAt: m.deadlineAt,
        });
      }
    } else if (m.reconnectDeadlineAt === null) {
      m.reconnectDeadlineAt = nowMs + this.reconnectMs;
    }
    this.persistMatch(m);
    return true;
  }

  public forceFinishMatch(matchId: string, winnerSide: 'me' | 'peer' | 'draw', reason: string): boolean {
    const m = this.matches.get(matchId);
    if (!m || m.phase === 'finished') return false;
    const msg =
      winnerSide === 'draw'
        ? `Match ended by organiser (${reason}).`
        : `${winnerSide === 'me' ? m.playerAName : m.playerBName} awarded the win (${reason}).`;
    if (m.session) {
      m.session.winner = winnerSide;
      this.emitTurnResult(m, m.session.turn, [msg], [{ type: 'message', text: msg }], winnerSide, reason, null);
    } else {
      for (const pid of [m.playerAId, m.playerBId]) {
        this.opts.sendToPlayer(pid, { type: 'pvp_state', matchId: m.matchId, status: 'cancelled', text: msg });
      }
    }
    this.finishAndRemoveMatch(m);
    return true;
  }

  public cancelMatch(matchId: string, reason: string): boolean {
    const m = this.matches.get(matchId);
    if (!m) return false;
    for (const pid of [m.playerAId, m.playerBId]) {
      this.opts.sendToPlayer(pid, { type: 'pvp_state', matchId: m.matchId, status: 'cancelled', text: reason });
    }
    this.finishAndRemoveMatch(m);
    return true;
  }

  public cancelPlayerBattle(playerId: string, reason: string): boolean {
    let cleared = false;
    const challengeId = this.playerToChallenge.get(playerId);
    if (challengeId) {
      const ch = this.challenges.get(challengeId);
      if (ch) {
        this.clearChallenge(ch);
        cleared = true;
      }
    }
    const matchId = this.playerToMatch.get(playerId);
    if (matchId) {
      if (this.cancelMatch(matchId, reason)) cleared = true;
    }
    return cleared;
  }

  public pauseAllActiveMatches(_nowMs?: number): number {
    let count = 0;
    for (const m of this.matches.values()) {
      if (m.phase === 'finished' || m.adminPaused) continue;
      if (this.pauseMatch(m.matchId)) count += 1;
    }
    return count;
  }

  public resumeAllAdminPausedMatches(_nowMs?: number): number {
    let count = 0;
    for (const m of this.matches.values()) {
      if (m.phase === 'finished' || !m.adminPaused) continue;
      if (this.resumeMatch(m.matchId)) count += 1;
    }
    return count;
  }

  public getLiveSnapshot(matchId: string): LeagueMatchLiveSnapshot | null {
    const m = this.matches.get(matchId);
    if (!m || !m.session) return null;
    const s = m.session;
    return {
      turn: s.turn,
      paused: m.paused,
      reconnectDeadlineAt: m.reconnectDeadlineAt,
      sideAAlive: countAlive(s.myParty),
      sideBAlive: countAlive(s.peerParty),
      sideAHpPct: totalHpPct(s.myParty),
      sideBHpPct: totalHpPct(s.peerParty),
      sideAMons: s.myParty.map(summarizeMon),
      sideBMons: s.peerParty.map(summarizeMon),
    };
  }

  public getMatchRuntimeInfo(matchId: string): {
    turn: number;
    myNeedsSwitch: boolean;
    peerNeedsSwitch: boolean;
    partyA: MonInstance[];
    partyB: MonInstance[];
    activeIdxA: number;
    activeIdxB: number;
  } | null {
    const m = this.matches.get(matchId);
    if (!m || !m.session) return null;
    return {
      turn: m.session.turn,
      myNeedsSwitch: m.session.myNeedsSwitch,
      peerNeedsSwitch: m.session.peerNeedsSwitch,
      partyA: m.session.myParty,
      partyB: m.session.peerParty,
      activeIdxA: m.session.myActiveIdx,
      activeIdxB: m.session.peerActiveIdx,
    };
  }

  private clearChallenge(ch: PendingChallenge): void {
    this.challenges.delete(ch.challengeId);
    if (this.playerToChallenge.get(ch.fromPlayerId) === ch.challengeId) {
      this.playerToChallenge.delete(ch.fromPlayerId);
    }
    if (this.playerToChallenge.get(ch.toPlayerId) === ch.challengeId) {
      this.playerToChallenge.delete(ch.toPlayerId);
    }
  }

  public getActiveMatchId(playerId: string): string | null {
    return this.playerToMatch.get(playerId) ?? null;
  }

  public isPlayerBusy(playerId: string): boolean {
    return (
      this.playerToMatch.has(playerId) ||
      this.playerToChallenge.has(playerId) ||
      this.opts.isInGym(playerId)
    );
  }

  private withinChallengeRange(a: PlayerRecord, b: PlayerRecord): boolean {
    const dr = Math.abs(a.pos.row - b.pos.row);
    const dc = Math.abs(a.pos.col - b.pos.col);
    return Math.max(dr, dc) <= this.challengeRadius;
  }

  private sideOf(m: InternalPvpMatch, playerId: string): 'me' | 'peer' | null {
    if (m.playerAId === playerId) return 'me';
    if (m.playerBId === playerId) return 'peer';
    return null;
  }

  private sendMatchStartTo(m: InternalPvpMatch, side: 'me' | 'peer', resumed: boolean): void {
    const s = m.session;
    if (!s) return;
    const isA = side === 'me';
    const targetId = isA ? m.playerAId : m.playerBId;
    const myTeam = isA ? s.myParty : s.peerParty;
    const oppTeam = isA ? s.peerParty : s.myParty;
    const activeIdx = isA ? s.myActiveIdx : s.peerActiveIdx;
    const oppActiveIdx = isA ? s.peerActiveIdx : s.myActiveIdx;
    const myNeedsSwitch = isA ? s.myNeedsSwitch : s.peerNeedsSwitch;
    const oppNeedsSwitch = isA ? s.peerNeedsSwitch : s.myNeedsSwitch;
    const waitingForOpponent = isA ? m.pendingActionA !== null : m.pendingActionB !== null;
    const opponentDisconnected = isA ? m.disconnectedB !== null : m.disconnectedA !== null;

    const oppRec = this.opts.store.getPlayer(isA ? m.playerBId : m.playerAId);

    this.opts.sendToPlayer(targetId, {
      type: 'match_start',
      matchId: m.matchId,
      side,
      myTeam: structuredClone(myTeam),
      oppActive: structuredClone(oppTeam[oppActiveIdx]),
      oppName: isA ? m.playerBName : m.playerAName,
      oppProfile: oppRec?.profile ? structuredClone(oppRec.profile) : undefined,
      oppTeamCount: oppTeam.length,
      oppAliveCount: countAlive(oppTeam),
      activeIdx,
      turn: s.turn,
      deadlineAt: m.deadlineAt,
      turnSec: this.turnSec,
      battleLevel: m.battleLevel,
      myNeedsSwitch,
      oppNeedsSwitch,
      weather: s.field.weather,
      resumed,
      waitingForOpponent,
      opponentDisconnected,
      reconnectDeadlineAt: m.reconnectDeadlineAt,
    });
  }

  private sendTeamSelectTo(m: InternalPvpMatch, side: 'me' | 'peer'): void {
    const isA = side === 'me';
    this.opts.sendToPlayer(isA ? m.playerAId : m.playerBId, {
      type: 'pvp_team_select',
      matchId: m.matchId,
      opponentName: isA ? m.playerBName : m.playerAName,
      requiredCount: isA ? m.requiredCountA : m.requiredCountB,
      team: structuredClone(isA ? m.poolA : m.poolB),
      battleLevel: m.battleLevel,
      deadlineAt: m.deadlineAt ?? this.opts.now() + this.teamSelectMs,
      waitingForOpponent: isA ? m.chosenA !== null : m.chosenB !== null,
    });
  }

  private sendError(playerId: string, code: string, message: string): void {
    this.opts.sendToPlayer(playerId, { type: 'error', code, message });
  }

  public handleChallenge(fromRec: PlayerRecord, targetPlayerId: string): void {
    const nowMs = this.opts.now();
    this.tick(nowMs);

    if (fromRec.playerId === targetPlayerId) {
      this.sendError(fromRec.playerId, 'pvp_invalid_target', 'You cannot challenge yourself.');
      return;
    }
    const targetRec = this.opts.getPlayerRecord(targetPlayerId);
    if (!targetRec || !this.opts.isPlayerOnline(targetPlayerId)) {
      this.sendError(fromRec.playerId, 'pvp_target_offline', 'That trainer is offline.');
      return;
    }
    if (this.isPlayerBusy(fromRec.playerId)) {
      this.sendError(fromRec.playerId, 'pvp_busy', 'Finish your current battle or challenge first.');
      return;
    }
    if (this.isPlayerBusy(targetPlayerId)) {
      this.sendError(fromRec.playerId, 'pvp_target_busy', `${targetRec.name} is busy right now.`);
      return;
    }
    if (!this.withinChallengeRange(fromRec, targetRec)) {
      this.sendError(
        fromRec.playerId,
        'pvp_too_far',
        `Move within ${this.challengeRadius} tiles of ${targetRec.name} to challenge them.`
      );
      return;
    }
    if (!fromRec.state?.party.length || !targetRec.state?.party.length) {
      this.sendError(fromRec.playerId, 'pvp_no_party', 'Both trainers need at least one Pokémon to battle.');
      return;
    }

    const challengeId = `ch-${crypto.randomBytes(6).toString('hex')}`;
    const expiresAt = nowMs + this.acceptMs;
    const ch: PendingChallenge = {
      challengeId,
      fromPlayerId: fromRec.playerId,
      toPlayerId: targetPlayerId,
      createdAt: nowMs,
      expiresAt,
    };
    this.challenges.set(challengeId, ch);
    this.playerToChallenge.set(fromRec.playerId, challengeId);
    this.playerToChallenge.set(targetPlayerId, challengeId);

    this.opts.sendToPlayer(targetPlayerId, {
      type: 'pvp_invite',
      challengeId,
      fromPlayerId: fromRec.playerId,
      fromName: fromRec.name,
      expiresAt,
    });
    this.opts.sendToPlayer(fromRec.playerId, {
      type: 'pvp_state',
      matchId: challengeId,
      status: 'waiting_opponent',
      text: `Challenge sent to ${targetRec.name}...`,
      deadlineAt: expiresAt,
    });
  }

  public handleReply(toRec: PlayerRecord, challengeId: string, accept: boolean): void {
    const nowMs = this.opts.now();
    this.tick(nowMs);

    const ch = this.challenges.get(challengeId);
    if (!ch || ch.toPlayerId !== toRec.playerId) {
      this.sendError(toRec.playerId, 'pvp_challenge_missing', 'Challenge expired or not found.');
      return;
    }
    this.clearChallenge(ch);

    const fromRec = this.opts.getPlayerRecord(ch.fromPlayerId);
    if (!accept) {
      if (fromRec) {
        this.opts.sendToPlayer(fromRec.playerId, {
          type: 'pvp_state',
          matchId: challengeId,
          status: 'cancelled',
          text: `${toRec.name} declined your challenge.`,
        });
      }
      return;
    }

    if (!fromRec || !this.opts.isPlayerOnline(fromRec.playerId)) {
      this.sendError(toRec.playerId, 'pvp_target_offline', 'Challenger went offline.');
      return;
    }
    if (this.isPlayerBusy(fromRec.playerId) || this.isPlayerBusy(toRec.playerId)) {
      this.sendError(toRec.playerId, 'pvp_busy', 'One of the trainers is no longer idle.');
      return;
    }
    if (!this.withinChallengeRange(fromRec, toRec)) {
      this.sendError(
        toRec.playerId,
        'pvp_too_far',
        `You must be within ${this.challengeRadius} tiles of each other.`
      );
      return;
    }
    if (!fromRec.state?.party.length || !toRec.state?.party.length) {
      this.sendError(toRec.playerId, 'pvp_no_party', 'Both trainers need at least one Pokémon to battle.');
      return;
    }

    const level = this.battleLevel;
    const poolA = normalizeTeamForPvp(this.opts.db, fromRec.state.party, level);
    const poolB = normalizeTeamForPvp(this.opts.db, toRec.state.party, level);
    const matchId = `pvp-${crypto.randomBytes(8).toString('hex')}`;
    const seed = crypto.randomInt(1, 0x7fffffff);

    const match: InternalPvpMatch = {
      matchId,
      kind: 'casual',
      leagueMatchId: null,
      seedA: null,
      seedB: null,
      phase: 'team_select',
      playerAId: fromRec.playerId,
      playerBId: toRec.playerId,
      playerAName: fromRec.name,
      playerBName: toRec.name,
      playerAArchetype: fromRec.profile.archetype || 'ace',
      playerBArchetype: toRec.profile.archetype || 'ace',
      seed,
      battleLevel: level,
      requiredCountA: Math.min(this.teamSize, poolA.length),
      requiredCountB: Math.min(this.teamSize, poolB.length),
      poolA,
      poolB,
      chosenA: null,
      chosenB: null,
      session: null,
      pendingActionA: null,
      pendingActionB: null,
      deadlineAt: nowMs + this.teamSelectMs,
      remainingTurnMs: null,
      matchEndsAt: null,
      remainingMatchMs: null,
      paused: false,
      adminPaused: false,
      disconnectedA: null,
      disconnectedB: null,
      reconnectDeadlineAt: null,
    };

    this.matches.set(matchId, match);
    this.playerToMatch.set(match.playerAId, matchId);
    this.playerToMatch.set(match.playerBId, matchId);
    this.persistMatch(match);

    this.sendTeamSelectTo(match, 'me');
    this.sendTeamSelectTo(match, 'peer');
  }

  public handleTeamSelect(rec: PlayerRecord, matchId: string, partyIdx: number[]): void {
    const nowMs = this.opts.now();
    const m = this.matches.get(matchId);
    if (!m || m.phase !== 'team_select') {
      this.sendError(rec.playerId, 'pvp_match_missing', 'Active team-select match not found.');
      return;
    }
    const side = this.sideOf(m, rec.playerId);
    if (!side) {
      this.sendError(rec.playerId, 'pvp_not_participant', 'You are not in this match.');
      return;
    }
    const isA = side === 'me';
    if ((isA && m.chosenA !== null) || (!isA && m.chosenB !== null)) {
      this.sendError(rec.playerId, 'already_chosen', 'Your team is already locked in.');
      return;
    }

    const pool = isA ? m.poolA : m.poolB;
    const required = isA ? m.requiredCountA : m.requiredCountB;
    const unique = new Set(partyIdx);
    if (
      partyIdx.length !== required ||
      unique.size !== required ||
      partyIdx.some((i) => !Number.isInteger(i) || i < 0 || i >= pool.length)
    ) {
      this.sendError(
        rec.playerId,
        'invalid_team',
        `Choose exactly ${required} distinct Pokémon from your party.`
      );
      return;
    }

    if (isA) m.chosenA = [...partyIdx];
    else m.chosenB = [...partyIdx];

    if (m.chosenA && m.chosenB) {
      this.startBattleFromSelections(m, nowMs);
      return;
    }

    this.persistMatch(m);
    this.opts.sendToPlayer(rec.playerId, {
      type: 'pvp_state',
      matchId: m.matchId,
      status: 'waiting_opponent',
      text: 'Waiting for opponent to pick their team...',
      deadlineAt: m.deadlineAt,
    });
  }

  private startBattleFromSelections(m: InternalPvpMatch, nowMs: number): void {
    const idxA = m.chosenA ?? Array.from({ length: m.requiredCountA }, (_, i) => i);
    const idxB = m.chosenB ?? Array.from({ length: m.requiredCountB }, (_, i) => i);
    const teamA = idxA.map((i) => structuredClone(m.poolA[i]!));
    const teamB = idxB.map((i) => structuredClone(m.poolB[i]!));

    m.session = createPvpSession(
      m.seed,
      { name: m.playerAName, archetype: m.playerAArchetype },
      teamA,
      { name: m.playerBName, archetype: m.playerBArchetype },
      teamB
    );
    m.phase = 'battle';
    m.pendingActionA = null;
    m.pendingActionB = null;
    m.deadlineAt = m.paused ? null : nowMs + this.turnMs;
    m.remainingTurnMs = m.paused ? this.turnMs : null;

    this.persistMatch(m);
    this.sendMatchStartTo(m, 'me', false);
    this.sendMatchStartTo(m, 'peer', false);
  }

  public handleAction(rec: PlayerRecord, matchId: string, turn: number, action: ClientPvpAction): void {
    const nowMs = this.opts.now();
    const m = this.matches.get(matchId);
    if (!m || m.phase !== 'battle' || !m.session) {
      this.sendError(rec.playerId, 'pvp_match_missing', 'Active PvP match not found.');
      return;
    }
    const side = this.sideOf(m, rec.playerId);
    if (!side) {
      this.sendError(rec.playerId, 'pvp_not_participant', 'You are not in this match.');
      return;
    }

    // Forfeit resolves immediately at any point during battle
    if (action.kind === 'forfeit') {
      const winner: 'me' | 'peer' = side === 'me' ? 'peer' : 'me';
      const forfeiterName = side === 'me' ? m.playerAName : m.playerBName;
      m.session.winner = winner;
      const msg = `${forfeiterName} forfeited the Link Battle!`;
      this.emitTurnResult(m, m.session.turn, [msg], [{ type: 'message', text: msg }], winner, 'forfeit', null);
      this.finishAndRemoveMatch(m, { winnerSide: winner, reason: 'forfeit' });
      return;
    }

    if (m.paused) {
      this.sendError(rec.playerId, 'match_paused', 'Match is paused waiting for reconnect.');
      return;
    }

    const s = m.session;
    if (s.myNeedsSwitch || s.peerNeedsSwitch) {
      this.sendError(rec.playerId, 'switch_required', 'A fainted Pokémon must be replaced first.');
      return;
    }
    if (turn !== s.turn) {
      this.sendError(rec.playerId, 'turn_mismatch', `Expected turn ${s.turn}, got ${turn}.`);
      return;
    }

    const isA = side === 'me';
    if ((isA && m.pendingActionA !== null) || (!isA && m.pendingActionB !== null)) {
      this.sendError(rec.playerId, 'already_acted', 'Your choice for this turn is already locked.');
      return;
    }

    if (action.kind === 'switch') {
      const party = isA ? s.myParty : s.peerParty;
      const activeIdx = isA ? s.myActiveIdx : s.peerActiveIdx;
      const target = party[action.partyIdx];
      if (!target || target.hp <= 0 || action.partyIdx === activeIdx) {
        this.sendError(rec.playerId, 'invalid_switch', 'Choose a healthy reserve Pokémon.');
        return;
      }
    }

    if (isA) m.pendingActionA = action;
    else m.pendingActionB = action;

    if (m.pendingActionA && m.pendingActionB) {
      this.resolveLockedTurn(m, nowMs);
      return;
    }

    this.persistMatch(m);
    // Notify ONLY the sender so the opponent cannot learn anything about the choice early.
    this.opts.sendToPlayer(rec.playerId, {
      type: 'pvp_state',
      matchId: m.matchId,
      status: 'action_accepted',
      text: 'Waiting for opponent...',
      turn: s.turn,
      deadlineAt: m.deadlineAt,
    });
  }

  private resolveLockedTurn(m: InternalPvpMatch, nowMs: number): void {
    const s = m.session;
    if (!s || !m.pendingActionA || !m.pendingActionB) return;

    const resolvedTurn = s.turn;
    const actA = m.pendingActionA;
    const actB = m.pendingActionB;
    m.pendingActionA = null;
    m.pendingActionB = null;

    const res = resolvePvpTurn(this.opts.db, s, actA, actB);
    const nextDeadline = res.winner ? null : nowMs + this.turnMs;
    m.deadlineAt = nextDeadline;
    m.remainingTurnMs = null;

    this.emitTurnResult(m, resolvedTurn, res.events, res.visualEvents, res.winner, undefined, nextDeadline);
    if (res.winner) {
      this.finishAndRemoveMatch(m, {
        winnerSide: res.winner,
        reason: res.winner === 'draw' ? 'double_ko' : 'ko',
      });
    } else {
      this.persistMatch(m);
      if (m.kind === 'league' && m.leagueMatchId) {
        this.opts.onLeagueMatchEvent?.(m.leagueMatchId, 'turn');
      }
    }
  }

  private emitTurnResult(
    m: InternalPvpMatch,
    resolvedTurn: number,
    events: string[],
    visualEvents: BattleVisualEvent[],
    winner: 'me' | 'peer' | 'draw' | null,
    reason: string | undefined,
    deadlineAt: number | null
  ): void {
    const s = m.session!;
    const myActiveA = structuredClone(s.myParty[s.myActiveIdx]);
    const oppActiveA = structuredClone(s.peerParty[s.peerActiveIdx]);

    this.opts.sendToPlayer(m.playerAId, {
      type: 'turn_result',
      matchId: m.matchId,
      turn: resolvedTurn,
      events,
      visualEvents,
      myActive: myActiveA,
      oppActive: oppActiveA,
      myTeam: structuredClone(s.myParty),
      activeIdx: s.myActiveIdx,
      oppAliveCount: countAlive(s.peerParty),
      needSwitch: s.myNeedsSwitch,
      oppNeedsSwitch: s.peerNeedsSwitch,
      winner,
      nextTurn: s.turn,
      deadlineAt,
      reason,
      weather: s.field.weather,
    });

    this.opts.sendToPlayer(m.playerBId, {
      type: 'turn_result',
      matchId: m.matchId,
      turn: resolvedTurn,
      events,
      visualEvents: flipVisualEventsForPeer(visualEvents),
      myActive: structuredClone(oppActiveA),
      oppActive: structuredClone(myActiveA),
      myTeam: structuredClone(s.peerParty),
      activeIdx: s.peerActiveIdx,
      oppAliveCount: countAlive(s.myParty),
      needSwitch: s.peerNeedsSwitch,
      oppNeedsSwitch: s.myNeedsSwitch,
      winner: flipWinner(winner),
      nextTurn: s.turn,
      deadlineAt,
      reason,
      weather: s.field.weather,
    });
  }

  public handleForcedSwitch(rec: PlayerRecord, matchId: string, partyIdx: number): void {
    const nowMs = this.opts.now();
    const m = this.matches.get(matchId);
    if (!m || m.phase !== 'battle' || !m.session) {
      this.sendError(rec.playerId, 'pvp_match_missing', 'Active PvP match not found.');
      return;
    }
    const side = this.sideOf(m, rec.playerId);
    if (!side) {
      this.sendError(rec.playerId, 'pvp_not_participant', 'You are not in this match.');
      return;
    }
    const s = m.session;
    const needs = side === 'me' ? s.myNeedsSwitch : s.peerNeedsSwitch;
    if (!needs) {
      this.sendError(rec.playerId, 'switch_not_required', 'No forced switch is pending for you.');
      return;
    }
    const res = applyPvpForcedSwitchDetailed(this.opts.db, s, side, partyIdx);
    if (!res.message) {
      this.sendError(rec.playerId, 'invalid_switch', 'Choose a healthy Pokémon to send out.');
      return;
    }

    const stillSwitching = s.myNeedsSwitch || s.peerNeedsSwitch;
    m.deadlineAt = s.winner ? null : stillSwitching ? m.deadlineAt ?? nowMs + this.turnMs : nowMs + this.turnMs;
    m.remainingTurnMs = null;

    this.emitSwitchUpdate(m, side, res.events, res.visualEvents);
    if (s.winner) {
      this.finishAndRemoveMatch(m, {
        winnerSide: s.winner,
        reason: s.winner === 'draw' ? 'double_ko' : 'ko',
      });
    } else {
      this.persistMatch(m);
      if (m.kind === 'league' && m.leagueMatchId) {
        this.opts.onLeagueMatchEvent?.(m.leagueMatchId, 'switch');
      }
    }
  }

  private emitSwitchUpdate(
    m: InternalPvpMatch,
    side: 'me' | 'peer',
    events: string[],
    visualEvents: BattleVisualEvent[]
  ): void {
    const s = m.session!;
    const myActiveA = structuredClone(s.myParty[s.myActiveIdx]);
    const oppActiveA = structuredClone(s.peerParty[s.peerActiveIdx]);

    this.opts.sendToPlayer(m.playerAId, {
      type: 'pvp_switch_update',
      matchId: m.matchId,
      side,
      myActive: myActiveA,
      oppActive: oppActiveA,
      myTeam: structuredClone(s.myParty),
      activeIdx: s.myActiveIdx,
      oppAliveCount: countAlive(s.peerParty),
      myNeedsSwitch: s.myNeedsSwitch,
      oppNeedsSwitch: s.peerNeedsSwitch,
      turn: s.turn,
      deadlineAt: m.deadlineAt,
      events,
      visualEvents,
      winner: s.winner,
    });

    this.opts.sendToPlayer(m.playerBId, {
      type: 'pvp_switch_update',
      matchId: m.matchId,
      side: side === 'me' ? 'peer' : 'me',
      myActive: structuredClone(oppActiveA),
      oppActive: structuredClone(myActiveA),
      myTeam: structuredClone(s.peerParty),
      activeIdx: s.peerActiveIdx,
      oppAliveCount: countAlive(s.myParty),
      myNeedsSwitch: s.peerNeedsSwitch,
      oppNeedsSwitch: s.myNeedsSwitch,
      turn: s.turn,
      deadlineAt: m.deadlineAt,
      events,
      visualEvents: flipVisualEventsForPeer(visualEvents),
      winner: flipWinner(s.winner),
    });
  }

  private firstUsableMoveAction(m: InternalPvpMatch, side: 'me' | 'peer'): PvpAction {
    const s = m.session!;
    const mon = side === 'me' ? s.myParty[s.myActiveIdx] : s.peerParty[s.peerActiveIdx];
    const fieldSide = side === 'me' ? 'player' : 'enemy';
    const usable = getUsableMoveIndices(mon, s.field, fieldSide);
    return { kind: 'move', moveIdx: usable[0] ?? 0 };
  }

  public handleDisconnect(playerId: string): void {
    const nowMs = this.opts.now();

    // Cancel pending challenge involving the disconnected player
    const chId = this.playerToChallenge.get(playerId);
    if (chId) {
      const ch = this.challenges.get(chId);
      if (ch) {
        this.clearChallenge(ch);
        const otherId = ch.fromPlayerId === playerId ? ch.toPlayerId : ch.fromPlayerId;
        this.opts.sendToPlayer(otherId, {
          type: 'pvp_state',
          matchId: chId,
          status: 'cancelled',
          text: 'Opponent disconnected.',
        });
      }
    }

    const matchId = this.playerToMatch.get(playerId);
    if (!matchId) return;
    const m = this.matches.get(matchId);
    if (!m || m.phase === 'finished') return;

    const side = this.sideOf(m, playerId);
    if (!side) return;
    if (side === 'me') m.disconnectedA = nowMs;
    else m.disconnectedB = nowMs;

    if (!m.paused) {
      m.paused = true;
      m.remainingTurnMs = m.deadlineAt !== null ? Math.max(1000, m.deadlineAt - nowMs) : this.turnMs;
      m.deadlineAt = null;
      if (m.matchEndsAt !== null) {
        m.remainingMatchMs = Math.max(1000, m.matchEndsAt - nowMs);
        m.matchEndsAt = null;
      }
      m.reconnectDeadlineAt = nowMs + this.reconnectMs;
    }

    this.persistMatch(m);
    if (m.kind === 'league' && m.leagueMatchId) {
      this.opts.onLeagueMatchEvent?.(m.leagueMatchId, 'state');
    }

    const otherId = side === 'me' ? m.playerBId : m.playerAId;
    const dcName = side === 'me' ? m.playerAName : m.playerBName;
    if (this.opts.isPlayerOnline(otherId)) {
      this.opts.sendToPlayer(otherId, {
        type: 'pvp_state',
        matchId: m.matchId,
        status: 'paused',
        text: `${dcName} disconnected. Waiting up to ${this.reconnectSec}s to reconnect...`,
        reconnectDeadlineAt: m.reconnectDeadlineAt,
      });
    }
  }

  public handleReconnect(playerId: string): void {
    const nowMs = this.opts.now();
    const matchId = this.playerToMatch.get(playerId);
    if (!matchId) return;
    const m = this.matches.get(matchId);
    if (!m || m.phase === 'finished') return;

    const side = this.sideOf(m, playerId);
    if (!side) return;
    if (side === 'me') m.disconnectedA = null;
    else m.disconnectedB = null;

    const wasPaused = m.paused;
    if (m.paused && !m.adminPaused && m.disconnectedA === null && m.disconnectedB === null) {
      m.paused = false;
      m.reconnectDeadlineAt = null;
      m.deadlineAt = nowMs + (m.remainingTurnMs ?? (m.phase === 'team_select' ? this.teamSelectMs : this.turnMs));
      m.remainingTurnMs = null;
      if (m.remainingMatchMs !== null) {
        m.matchEndsAt = nowMs + m.remainingMatchMs;
        m.remainingMatchMs = null;
      }
    }

    this.persistMatch(m);
    if (m.kind === 'league' && m.leagueMatchId) {
      this.opts.onLeagueMatchEvent?.(m.leagueMatchId, 'state');
    }

    const otherId = side === 'me' ? m.playerBId : m.playerAId;
    if (wasPaused && !m.paused && this.opts.isPlayerOnline(otherId)) {
      this.opts.sendToPlayer(otherId, {
        type: 'pvp_state',
        matchId: m.matchId,
        status: 'resumed',
        text: 'Opponent reconnected! Match resumed.',
        deadlineAt: m.deadlineAt,
      });
    }

    if (m.phase === 'team_select') {
      this.sendTeamSelectTo(m, side);
    } else if (m.phase === 'battle') {
      this.sendMatchStartTo(m, side, true);
    }
  }

  public tick(nowMs: number = this.opts.now()): void {
    // 1. Challenge accept timeouts (20s)
    for (const ch of Array.from(this.challenges.values())) {
      if (nowMs >= ch.expiresAt) {
        this.clearChallenge(ch);
        this.opts.sendToPlayer(ch.fromPlayerId, {
          type: 'pvp_state',
          matchId: ch.challengeId,
          status: 'cancelled',
          text: 'Challenge expired.',
        });
        this.opts.sendToPlayer(ch.toPlayerId, {
          type: 'pvp_state',
          matchId: ch.challengeId,
          status: 'cancelled',
          text: 'Challenge expired.',
        });
      }
    }

    // 2. Match reconnect / match-limit / team-select / turn / forced-switch timeouts
    for (const m of Array.from(this.matches.values())) {
      if (m.adminPaused) continue;

      if (m.paused) {
        if (m.reconnectDeadlineAt !== null && nowMs >= m.reconnectDeadlineAt) {
          const aDc = m.disconnectedA !== null;
          const bDc = m.disconnectedB !== null;
          const winner: 'me' | 'peer' | 'draw' = aDc && bDc ? 'draw' : aDc ? 'peer' : 'me';
          const msg =
            winner === 'draw'
              ? 'Both trainers disconnected for 60s. Match ended in a draw.'
              : `${aDc ? m.playerAName : m.playerBName} failed to reconnect in ${this.reconnectSec}s and forfeited!`;
          if (m.session) {
            m.session.winner = winner;
            this.emitTurnResult(m, m.session.turn, [msg], [{ type: 'message', text: msg }], winner, 'disconnect_forfeit', null);
          } else {
            this.opts.sendToPlayer(m.playerAId, {
              type: 'pvp_state',
              matchId: m.matchId,
              status: 'cancelled',
              text: msg,
            });
            this.opts.sendToPlayer(m.playerBId, {
              type: 'pvp_state',
              matchId: m.matchId,
              status: 'cancelled',
              text: msg,
            });
          }
          this.finishAndRemoveMatch(m, { winnerSide: winner, reason: 'disconnect_forfeit' });
        }
        continue;
      }

      if (m.matchEndsAt !== null && nowMs >= m.matchEndsAt && m.session) {
        const outcome = computeTimeLimitOutcome(
          m.session.myParty,
          m.session.peerParty,
          m.seedA,
          m.seedB
        );
        m.session.winner = outcome.winnerSide;
        const msg =
          outcome.winnerSide === 'draw'
            ? 'Time limit reached! Match ended in a draw.'
            : `Time limit reached! ${outcome.winnerSide === 'me' ? m.playerAName : m.playerBName} wins!`;
        this.emitTurnResult(
          m,
          m.session.turn,
          [msg],
          [{ type: 'message', text: msg }],
          outcome.winnerSide,
          outcome.reason,
          null
        );
        this.finishAndRemoveMatch(m, outcome);
        continue;
      }

      if (m.deadlineAt === null || nowMs < m.deadlineAt) continue;

      if (m.phase === 'team_select') {
        this.startBattleFromSelections(m, nowMs);
        continue;
      }

      if (m.phase === 'battle' && m.session) {
        const s = m.session;
        if (s.myNeedsSwitch || s.peerNeedsSwitch) {
          if (s.myNeedsSwitch) {
            const idx = s.myParty.findIndex((mon, i) => i !== s.myActiveIdx && mon.hp > 0);
            const pick = idx >= 0 ? idx : s.myParty.findIndex((mon) => mon.hp > 0);
            if (pick >= 0) {
              const res = applyPvpForcedSwitchDetailed(this.opts.db, s, 'me', pick);
              this.emitSwitchUpdate(m, 'me', res.events, res.visualEvents);
            }
          }
          if (!s.winner && s.peerNeedsSwitch) {
            const idx = s.peerParty.findIndex((mon, i) => i !== s.peerActiveIdx && mon.hp > 0);
            const pick = idx >= 0 ? idx : s.peerParty.findIndex((mon) => mon.hp > 0);
            if (pick >= 0) {
              const res = applyPvpForcedSwitchDetailed(this.opts.db, s, 'peer', pick);
              this.emitSwitchUpdate(m, 'peer', res.events, res.visualEvents);
            }
          }
          if (s.winner) {
            this.finishAndRemoveMatch(m, {
              winnerSide: s.winner,
              reason: s.winner === 'draw' ? 'double_ko' : 'ko',
            });
          } else {
            m.deadlineAt = s.myNeedsSwitch || s.peerNeedsSwitch ? nowMs + this.turnMs : nowMs + this.turnMs;
            this.persistMatch(m);
            if (m.kind === 'league' && m.leagueMatchId) {
              this.opts.onLeagueMatchEvent?.(m.leagueMatchId, 'switch');
            }
          }
          continue;
        }

        if (!m.pendingActionA) m.pendingActionA = this.firstUsableMoveAction(m, 'me');
        if (!m.pendingActionB) m.pendingActionB = this.firstUsableMoveAction(m, 'peer');
        this.resolveLockedTurn(m, nowMs);
      }
    }
  }
}
