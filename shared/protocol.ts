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
  turnSec: number;
  reconnectSec: number;
  matchLimitSec: number;
  joinRateLimitPerIp?: number;
  joinRateLimitPerCode?: number;
  joinRateLimitWindowMs?: number;
  maxBoxSize?: number;
  maxNewCreaturesPerSave?: number;
  gyms: GymConfig[];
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
  cooldowns: Record<string, number>;
  tutorialStep: number;
  lastSeen: number;
}

export type PublicPlayerRecord = Omit<PlayerRecord, 'tokenHash' | 'eventCode'>;

export interface PlayerLook {
  archetype: string;
  gender: 'boy' | 'girl';
  hairId: string;
  headgearId: string;
  ramps?: TrainerProfile['ramps'] | null;
}

export interface NearbyPlayer {
  playerId: string;
  name: string;
  row: number;
  col: number;
  facing: Direction;
  profile: PlayerLook;
}

export type ClientPvpAction =
  | { kind: 'move'; moveIdx: number }
  | { kind: 'switch'; partyIdx: number }
  | { kind: 'forfeit' };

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
  | { type: 'pvp_action'; matchId: string; turn: number; action: ClientPvpAction }
  | { type: 'pvp_switch'; matchId: string; partyIdx: number }
  | { type: 'league_checkin'; code: string }
  | { type: 'league_team'; partyIdx: [number, number, number] };

export type ServerMessage =
  | {
      type: 'auth_ok';
      record: PublicPlayerRecord;
      config: EventConfig;
      serverNow: number;
      activeMatchId: string | null;
    }
  | { type: 'save_ok'; version: number }
  | { type: 'save_conflict'; version: number; state: GameState | null }
  | { type: 'players'; players: NearbyPlayer[] }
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
  | { type: 'pvp_invite'; challengeId: string; fromName: string }
  | { type: 'match_start'; matchId: string; side: 'me' | 'peer'; myTeam: unknown[]; oppActive: unknown }
  | {
      type: 'turn_result';
      matchId: string;
      turn: number;
      events: string[];
      myActive: unknown;
      oppActive: unknown;
      needSwitch: boolean;
      winner: 'me' | 'peer' | 'draw' | null;
    }
  | { type: 'league_update'; bracket: unknown; myMatch: unknown; roundEndsAt: number | null }
  | { type: 'notice'; text: string; level: 'info' | 'warn' | 'error' }
  | { type: 'error'; code: string; message: string };
