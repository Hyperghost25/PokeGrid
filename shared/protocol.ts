import type { BattleVisualEvent } from '../client/src/core/battleEvents.ts';
import type { GameState } from '../client/src/core/gameState.ts';
import type { TrainerProfile } from '../client/src/trainerProfile.ts';
import type { Direction } from '../client/src/types.ts';

export const MAX_MESSAGE_BYTES = 64 * 1024;
export const NEARBY_PLAYER_RADIUS_TILES = 20;
export const PLAYERS_BROADCAST_INTERVAL_MS = 1000;
export const HEARTBEAT_INTERVAL_MS = 15_000;
export const HEARTBEAT_MAX_MISSED = 2;
export const RECONNECT_BACKOFF_MS = [1000, 2000, 4000, 8000, 15_000] as const;

export interface GymConfig {
  gymId: string;
  name: string;
  buildingId: number;
  badgeId: string;
  code: string;
  trainerSlug: string;
}

export interface GymTeamMember {
  species: string;
  speciesId: number;
  level: number;
  moves: number[];
}

export interface GymLossHint {
  gymId: string;
  name: string;
  type: string;
  counteredBy: string;
  zoneName: string;
  examples: string[];
}

export interface EventConfig {
  badgesRequired: number;
  helpdeskLocation?: string;
  qualificationCutoff: string;
  levelCaps: number[];
  xpMultiplier: number;
  benchXpShare: number;
  starterLevel: number;
  startBalls: number;
  greatBallRefill?: number;
  greatBallBadgeCount?: number;
  startPotions: number;
  encounterCooldownSec?: number;
  encounterExpireSec?: number;
  encounterFailsafeSec?: number;
  gpsEncounterMinM?: number;
  gpsEncounterMaxM?: number;
  manualEncounterChanceDenom?: number;
  wildLevelMinOffset?: number;
  wildLevelMaxOffset?: number;
  wildLevelMin?: number;
  gymLossCooldownSec: number;
  gymMinBattleSec?: number;
  gymTicketTtlSec?: number;
  gpsMaxAccuracyM: number;
  gpsMinMoveM: number;
  speedLockKmh: number;
  leagueLevel: number;
  leagueTeamSize: number;
  leagueVenue?: string;
  leagueVenueCode?: string;
  leagueCheckInSec?: number;
  leagueTeamLockSec?: number;
  pvpChallengeRadiusTiles?: number;
  pvpAcceptSec?: number;
  pvpTeamSelectSec?: number;
  turnSec: number;
  reconnectSec: number;
  matchLimitSec: number;
  joinRateLimitPerIp?: number;
  joinRateLimitPerCode?: number;
  joinRateLimitWindowMs?: number;
  maxBoxSize?: number;
  maxNewCreaturesPerSave?: number;
  lateStarterLevel?: number;
  lateStartBalls?: number;
  tutorialWalkSteps?: number;
  tutorialAreaRadius?: number;
  tutorialMoveBonusBalls?: number;
  tutorialCatchBonusBalls?: number;
  tutorialTrainerBonusPotions?: number;
  gyms: GymConfig[];
}

export interface AuditEntry {
  at: number;
  actor: string;
  action: string;
  targetId?: string | null;
  details: string;
}

export interface GymStatsEntry {
  battles: number;
  wins: number;
  losses: number;
}

export interface EventState {
  released: boolean;
  releasedAt: number | null;
  paused: boolean;
  pauseReason: string | null;
  xpMultiplierOverride?: number | null;
  cutoffOverride?: string | null;
  gymCodeOverrides?: Record<string, string>;
  gymStats?: Record<string, GymStatsEntry>;
}

export interface TutorialRewardApplied {
  key: string;
  pokeBalls?: number;
  potions?: number;
}

export interface EventCodeEntry {
  code: string;
  playerId: string | null;
  createdAt: number;
  claimedAt: number | null;
}

export interface RejectedSaveEntry {
  at: number;
  playerId: string;
  name: string;
  version: number;
  reason: string;
}

export interface PlayerBadge {
  gymId: string;
  at: number;
}

export interface PlayerPos {
  row: number;
  col: number;
  facing: Direction;
}

export interface PlayerRecord {
  playerId: string;
  tokenHash: string;
  eventCode?: string;
  name: string;
  profile: TrainerProfile;
  state: GameState | null;
  saveVersion: number;
  badges: PlayerBadge[];
  qualifiedAt: number | null;
  pos: PlayerPos;
  mode: 'manual' | 'gps';
  modeExpiresAt?: number | null;
  cooldowns: Record<string, number>;
  tutorialStep: number;
  tutorialRewardsClaimed?: string[];
  lateJoiner?: boolean;
  safetyAgreedAt?: number | null;
  lastSeen: number;
}

export type PublicPlayerRecord = Omit<PlayerRecord, 'tokenHash' | 'eventCode'>;

export interface PlayerLook {
  archetype: string;
  gender: 'boy' | 'girl';
  topId?: string;
  bottomId?: string;
  hairId: string;
  headgearId: string;
  miscId?: string;
  ramps?: TrainerProfile['ramps'] | null;
}

export interface NearbyPlayer {
  playerId: string;
  name: string;
  row: number;
  col: number;
  facing: Direction;
  profile: PlayerLook;
  busy?: boolean;
}

export type ClientPvpAction =
  | { kind: 'move'; moveIdx: number }
  | { kind: 'switch'; partyIdx: number }
  | { kind: 'forfeit' };

export type PersistedPvpMatch = Record<string, unknown> & {
  matchId: string;
  phase: 'team_select' | 'battle' | 'finished';
  playerAId: string;
  playerBId: string;
};

export type LeaguePhase =
  | 'idle'
  | 'checkin'
  | 'team_select'
  | 'draw_ready'
  | 'round_active'
  | 'final_ready'
  | 'complete';

export interface LeagueTeamPick {
  source: 'party' | 'box';
  idx: number;
}

export interface LeagueMonSummary {
  species: string;
  name: string;
  hp: number;
  maxHp: number;
  level: number;
  status: string;
}

export interface LeagueMatchLiveSnapshot {
  turn: number;
  paused: boolean;
  reconnectDeadlineAt: number | null;
  sideAAlive: number;
  sideBAlive: number;
  sideAHpPct: number;
  sideBHpPct: number;
  sideAMons: LeagueMonSummary[];
  sideBMons: LeagueMonSummary[];
}

export interface LeaguePlayerEntry {
  playerId: string;
  name: string;
  seed: number | null;
  qualifiedAt: number | null;
  badgeCount: number;
  lastBadgeAt: number | null;
  addedLate: boolean;
  addedAsNextBest: boolean;
  checkedIn: boolean;
  checkedInAt: number | null;
  teamLocked: boolean;
  teamLockedAt: number | null;
  teamCount: number;
  removed: boolean;
  eliminatedRound: number | null;
  finalRank: number | null;
}

export interface LeagueMatchEntry {
  matchId: string;
  round: number;
  roundLabel: string;
  slot: number;
  isFinal: boolean;
  isBye: boolean;
  playerAId: string | null;
  playerBId: string | null;
  playerAName: string | null;
  playerBName: string | null;
  seedA: number | null;
  seedB: number | null;
  status: 'pending' | 'active' | 'finished' | 'bye';
  winnerId: string | null;
  winnerName: string | null;
  winReason: string | null;
  pvpMatchId: string | null;
  startedAt: number | null;
  finishedAt: number | null;
  live?: LeagueMatchLiveSnapshot | null;
  overridden?: boolean;
}

export interface LeagueAuditEntry {
  at: number;
  action: string;
  actor: string;
  details: string;
}

export interface LeagueStandingRow {
  rank: number;
  playerId: string;
  name: string;
  seed: number | null;
  badges: number;
  qualifiedAt: number | null;
  eliminatedRound: number | null;
  status: string;
}

export interface LeaguePublicSnapshot {
  phase: LeaguePhase;
  venue: string;
  cutoffAt: number | null;
  checkInEndsAt: number | null;
  teamLockEndsAt: number | null;
  paused: boolean;
  pauseReason: string | null;
  bracketSize: number;
  currentRound: number;
  totalRounds: number;
  roundEndsAt: number | null;
  championId: string | null;
  championName: string | null;
  soleQualifier: boolean;
  players: LeaguePlayerEntry[];
  matches: LeagueMatchEntry[];
  auditLog: LeagueAuditEntry[];
  standings: LeagueStandingRow[];
}

export interface LeaguePoolOption extends LeagueTeamPick {
  species: string;
  name: string;
  level: number;
  maxHp: number;
  moves: string[];
}

export interface LeagueMyState {
  isQualifier: boolean;
  checkedIn: boolean;
  teamLocked: boolean;
  lockedTeam: LeagueMonSummary[] | null;
  pool: LeaguePoolOption[] | null;
  requiredCount: number;
  activeMatch: {
    matchId: string;
    round: number;
    roundLabel: string;
    opponentName: string;
    pvpMatchId: string | null;
    status: string;
  } | null;
  eliminated: boolean;
  isChampion: boolean;
  notice: string | null;
}

export type PersistedLeagueState = Record<string, unknown>;

export type ClientMessage =
  | { type: 'auth'; playerId: string; token: string }
  | { type: 'sync_state'; version: number; state: GameState }
  | { type: 'position'; lat: number; lon: number; accuracy: number }
  | { type: 'step'; row: number; col: number; facing: Direction }
  | { type: 'gym_enter'; code: string }
  | { type: 'gym_result'; ticketId: string; won: boolean }
  | { type: 'heal_at_centre'; buildingId: string | number }
  | { type: 'pvp_challenge'; targetPlayerId: string }
  | { type: 'pvp_reply'; challengeId: string; accept: boolean }
  | { type: 'pvp_team'; matchId: string; partyIdx: number[] }
  | { type: 'pvp_action'; matchId: string; turn: number; action: ClientPvpAction }
  | { type: 'pvp_switch'; matchId: string; partyIdx: number }
  | { type: 'league_checkin'; code: string }
  | { type: 'league_team'; picks?: LeagueTeamPick[]; partyIdx?: number[] }
  | {
      type: 'tutorial_action';
      action:
        | 'pick_starter'
        | 'complete_walk'
        | 'complete_catch'
        | 'complete_trainer'
        | 'agree_safety'
        | 'ack_release';
    };

export type ServerMessage =
  | {
      type: 'auth_ok';
      record: PublicPlayerRecord;
      config: EventConfig;
      serverNow: number;
      activeMatchId: string | null;
      playerEventCode?: string;
      eventReleased?: boolean;
      eventPaused?: boolean;
      eventPauseReason?: string | null;
    }
  | {
      type: 'tutorial_update';
      tutorialStep: number;
      released: boolean;
      lateJoiner: boolean;
      safetyAgreed: boolean;
      rewardsClaimed: string[];
      rewardApplied: TutorialRewardApplied | null;
      saveVersion?: number;
      state?: GameState | null;
    }
  | {
      type: 'config_update';
      config: EventConfig;
      eventReleased: boolean;
      eventPaused: boolean;
      pauseReason?: string | null;
    }
  | { type: 'cooldowns_update'; cooldowns: Record<string, number> }
  | { type: 'badge_revoked'; gymId: string; badgeId: string; total: number; qualified: boolean }
  | { type: 'save_ok'; version: number }
  | { type: 'save_conflict'; version: number; state: GameState | null }
  | { type: 'players'; players: NearbyPlayer[] }
  | {
      type: 'position_update';
      row: number;
      col: number;
      facing?: Direction;
      speedLocked: boolean;
      outOfBounds: boolean;
      outOfBoundsDirection?: string | null;
      returnDirection?: string | null;
      warning?: string;
    }
  | {
      type: 'mode_update';
      mode: 'manual' | 'gps';
      expiresAt?: number | null;
      reason?: string;
    }
  | {
      type: 'gym_ticket';
      ticketId: string;
      gymId: string;
      badgeId: string;
      trainerSlug: string;
      team: GymTeamMember[];
      issuedAt: number;
      expiresAt: number;
    }
  | { type: 'gym_denied'; reason: string }
  | {
      type: 'badge_granted';
      gymId: string;
      badgeId: string;
      total: number;
      qualified: boolean;
      qualifiedAt: number | null;
    }
  | {
      type: 'gym_loss_recorded';
      gymId: string;
      badgeId: string;
      cooldownUntil: number;
      hint: GymLossHint;
    }
  | { type: 'pvp_invite'; challengeId: string; fromName: string; fromPlayerId?: string; expiresAt?: number }
  | {
      type: 'pvp_team_select';
      matchId: string;
      opponentName: string;
      requiredCount: number;
      team: unknown[];
      battleLevel: number;
      deadlineAt: number;
      waitingForOpponent?: boolean;
    }
  | {
      type: 'match_start';
      matchId: string;
      side: 'me' | 'peer';
      myTeam: unknown[];
      oppActive: unknown;
      oppName?: string;
      oppProfile?: unknown;
      oppTeamCount?: number;
      oppAliveCount?: number;
      activeIdx?: number;
      turn?: number;
      deadlineAt?: number | null;
      turnSec?: number;
      battleLevel?: number;
      myNeedsSwitch?: boolean;
      oppNeedsSwitch?: boolean;
      weather?: string;
      resumed?: boolean;
      waitingForOpponent?: boolean;
      opponentDisconnected?: boolean;
      reconnectDeadlineAt?: number | null;
    }
  | {
      type: 'turn_result';
      matchId: string;
      turn: number;
      events: string[];
      visualEvents?: BattleVisualEvent[];
      myActive: unknown;
      oppActive: unknown;
      myTeam?: unknown[];
      activeIdx?: number;
      oppAliveCount?: number;
      needSwitch: boolean;
      oppNeedsSwitch?: boolean;
      winner: 'me' | 'peer' | 'draw' | null;
      nextTurn?: number;
      deadlineAt?: number | null;
      reason?: string;
      weather?: string;
    }
  | {
      type: 'pvp_switch_update';
      matchId: string;
      side: 'me' | 'peer';
      myActive: unknown;
      oppActive: unknown;
      myTeam: unknown[];
      activeIdx: number;
      oppAliveCount: number;
      myNeedsSwitch: boolean;
      oppNeedsSwitch: boolean;
      turn: number;
      deadlineAt: number | null;
      events: string[];
      visualEvents?: BattleVisualEvent[];
      winner?: 'me' | 'peer' | 'draw' | null;
    }
  | {
      type: 'pvp_state';
      matchId: string;
      status: 'waiting_opponent' | 'action_accepted' | 'paused' | 'resumed' | 'cancelled';
      text?: string;
      turn?: number;
      deadlineAt?: number | null;
      reconnectDeadlineAt?: number | null;
    }
  | { type: 'league_update'; bracket: LeaguePublicSnapshot; myMatch: LeagueMyState; roundEndsAt: number | null }
  | { type: 'notice'; text: string; level: 'info' | 'warn' | 'error' }
  | { type: 'error'; code: string; message: string };
