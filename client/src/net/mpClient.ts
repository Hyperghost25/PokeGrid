import type { GameState } from '../core/gameState.ts';
import { EVENT_CODE_STORAGE_KEY } from '../core/playerHud.ts';
import { localStorageAdapter, type StorageAdapter } from '../storage/browserStorage.ts';
import type { TrainerProfile } from '../trainerProfile.ts';
import type { Direction } from '../types.ts';
import {
  RECONNECT_BACKOFF_MS,
  type ClientPvpAction,
  type EventConfig,
  type GymLossHint,
  type GymTeamMember,
  type LeagueMyState,
  type LeaguePublicSnapshot,
  type LeagueTeamPick,
  type NearbyPlayer,
  type PublicPlayerRecord,
  type ServerMessage,
} from '../../../shared/protocol.ts';

export { RECONNECT_BACKOFF_MS };

export const AUTH_STORAGE_KEY = 'pokegrid-auth';

export interface AuthCredentials {
  playerId: string;
  token: string;
}

export interface JoinApiResponse {
  ok: boolean;
  playerId?: string;
  token?: string;
  name?: string;
  recovered?: boolean;
  error?: string;
  message?: string;
  retryAfterSec?: number;
}

export interface RemotePlayerState {
  playerId: string;
  name: string;
  archetype: string;
  gender: 'boy' | 'girl';
  topId?: string;
  bottomId?: string;
  hairId: string;
  headgearId: string;
  miscId?: string;
  ramps?: TrainerProfile['ramps'] | null;
  row: number;
  col: number;
  facing: Direction;
  busy?: boolean;
}

export interface MpClientCallbacks {
  onConnectedChange: (online: boolean, count: number) => void;
  onAuthOk?: (
    record: PublicPlayerRecord,
    activeMatchId: string | null,
    meta?: {
      eventReleased: boolean;
      eventPaused: boolean;
      eventPauseReason: string | null;
      playerEventCode?: string;
    }
  ) => void;
  onTutorialUpdate?: (msg: Extract<ServerMessage, { type: 'tutorial_update' }>) => void;
  onConfigUpdate?: (msg: Extract<ServerMessage, { type: 'config_update' }>) => void;
  onCooldownsUpdate?: (cooldowns: Record<string, number>) => void;
  onBadgeRevoked?: (msg: Extract<ServerMessage, { type: 'badge_revoked' }>) => void;
  onSaveOk?: (version: number) => void;
  onSaveConflict?: (version: number, state: GameState | null) => void;
  onSaveRejected?: (message: string) => void;
  onAuthFailed?: (message: string) => void;
  onStateSync: (state: GameState, message?: string) => void;
  onPositionCorrected: (row: number, col: number, facing: Direction) => void;
  onPositionUpdate?: (msg: {
    row: number;
    col: number;
    facing?: Direction;
    speedLocked: boolean;
    outOfBounds: boolean;
    outOfBoundsDirection?: string | null;
    returnDirection?: string | null;
    warning?: string;
  }) => void;
  onModeUpdate?: (mode: 'manual' | 'gps', expiresAt: number | null) => void;
  onRemotePlayersChanged: (players: RemotePlayerState[]) => void;
  onPvpInvite: (fromName: string, challengeId: string, expiresAt?: number) => void;
  onPvpTeamSelect?: (msg: Extract<ServerMessage, { type: 'pvp_team_select' }>) => void;
  onPvpMatchStart?: (msg: Extract<ServerMessage, { type: 'match_start' }>) => void;
  onPvpTurnResult?: (msg: Extract<ServerMessage, { type: 'turn_result' }>) => void;
  onPvpSwitchUpdate?: (msg: Extract<ServerMessage, { type: 'pvp_switch_update' }>) => void;
  onPvpState?: (msg: Extract<ServerMessage, { type: 'pvp_state' }>) => void;
  onRuleError: (message: string) => void;
  onConfig?: (config: EventConfig, serverNow: number) => void;
  onGymTicket?: (ticket: {
    ticketId: string;
    gymId: string;
    badgeId: string;
    trainerSlug: string;
    team: GymTeamMember[];
    issuedAt: number;
    expiresAt: number;
  }) => void;
  onGymDenied?: (reason: string) => void;
  onBadgeGranted?: (msg: {
    gymId: string;
    badgeId: string;
    total: number;
    qualified: boolean;
    qualifiedAt: number | null;
  }) => void;
  onGymLossRecorded?: (msg: {
    gymId: string;
    badgeId: string;
    cooldownUntil: number;
    hint: GymLossHint;
  }) => void;
  onGymError?: (code: string, message: string) => void;
  onLeagueUpdate?: (msg: {
    bracket: LeaguePublicSnapshot;
    myMatch: LeagueMyState;
    roundEndsAt: number | null;
  }) => void;
}

export function resolveDefaultWsUrl(
  loc: Pick<Location, 'protocol' | 'host'> = window.location
): string {
  const scheme = loc.protocol === 'https:' ? 'wss://' : 'ws://';
  return `${scheme}${loc.host}/ws`;
}

export function getReconnectDelayMs(attempt: number): number {
  const idx = Math.max(0, Math.min(attempt, RECONNECT_BACKOFF_MS.length - 1));
  return RECONNECT_BACKOFF_MS[idx];
}

export function loadAuth(storage: StorageAdapter = localStorageAdapter): AuthCredentials | null {
  const raw = storage.getItem(AUTH_STORAGE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (
      parsed &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      typeof (parsed as AuthCredentials).playerId === 'string' &&
      (parsed as AuthCredentials).playerId.length > 0 &&
      typeof (parsed as AuthCredentials).token === 'string' &&
      (parsed as AuthCredentials).token.length > 0
    ) {
      return {
        playerId: (parsed as AuthCredentials).playerId,
        token: (parsed as AuthCredentials).token,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function saveAuth(creds: AuthCredentials, storage: StorageAdapter = localStorageAdapter): void {
  storage.setItem(AUTH_STORAGE_KEY, JSON.stringify({ playerId: creds.playerId, token: creds.token }));
}

export function clearAuth(storage: StorageAdapter = localStorageAdapter): void {
  try {
    if (storage === localStorageAdapter && typeof window !== 'undefined') {
      window.localStorage.removeItem(AUTH_STORAGE_KEY);
      return;
    }
  } catch {
    // Ignore storage removal errors
  }
  storage.setItem(AUTH_STORAGE_KEY, '');
}

/**
 * Detects camera/chat/social in-app WebViews where localStorage may vanish.
 * Returns a short label when detected, or null for standard Chrome/Safari/Firefox browsers.
 */
export function detectInAppBrowser(userAgent: string): string | null {
  if (!userAgent) return null;
  if (/Instagram/i.test(userAgent)) return 'Instagram';
  if (/FBAN|FBAV|FB_IAB/i.test(userAgent)) return 'Facebook';
  if (/WhatsApp/i.test(userAgent)) return 'WhatsApp';
  if (/MicroMessenger/i.test(userAgent)) return 'WeChat';
  if (/\bLine\//i.test(userAgent)) return 'LINE';
  if (/Snapchat/i.test(userAgent)) return 'Snapchat';
  if (/Telegram/i.test(userAgent)) return 'Telegram';
  if (/LinkedInApp/i.test(userAgent)) return 'LinkedIn';
  if (/\bTwitter\b|X-Client/i.test(userAgent)) return 'X / Twitter';
  if (/;\s*wv\)/i.test(userAgent)) return 'Android in-app browser';
  if (/(iPhone|iPad|iPod)/i.test(userAgent) && /AppleWebKit/i.test(userAgent) && !/Safari\//i.test(userAgent)) {
    return 'iOS in-app browser';
  }
  return null;
}

export async function joinWithCode(
  eventCode: string,
  name: string,
  fetchFn: typeof fetch = fetch,
  storage: StorageAdapter = localStorageAdapter
): Promise<JoinApiResponse> {
  const res = await fetchFn('/api/join', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ eventCode: eventCode.trim().toUpperCase(), name: name.trim() }),
  });
  let data: JoinApiResponse;
  try {
    data = (await res.json()) as JoinApiResponse;
  } catch {
    return { ok: false, error: 'bad_response', message: `Server returned HTTP ${res.status}.` };
  }
  if (res.ok && data.ok && data.playerId && data.token) {
    saveAuth({ playerId: data.playerId, token: data.token }, storage);
    const normalizedCode = eventCode.trim().toUpperCase();
    if (normalizedCode) {
      try {
        storage.setItem(EVENT_CODE_STORAGE_KEY, normalizedCode);
      } catch {
        // Ignore storage write error
      }
    }
    return data;
  }
  return {
    ok: false,
    error: data.error ?? 'join_failed',
    message: data.message ?? 'Could not join with that code.',
    retryAfterSec: data.retryAfterSec,
  };
}

function nearbyToRemote(p: NearbyPlayer): RemotePlayerState {
  return {
    playerId: p.playerId,
    name: p.name,
    archetype: p.profile.archetype,
    gender: p.profile.gender,
    topId: p.profile.topId,
    bottomId: p.profile.bottomId,
    hairId: p.profile.hairId,
    headgearId: p.profile.headgearId,
    miscId: p.profile.miscId,
    ramps: p.profile.ramps ?? null,
    row: p.row,
    col: p.col,
    facing: p.facing,
    busy: Boolean(p.busy),
  };
}

export class MultiplayerClient {
  public playerId: string;
  private token: string;
  private readonly callbacks: MpClientCallbacks;
  private ws: WebSocket | null = null;
  private connected = false;
  private manuallyClosed = false;
  private targetUrl = '';
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private visibilityHandler: (() => void) | null = null;
  private serverOffsetMs = 0;
  private eventCode: string | null = null;
  private config: EventConfig | null = null;
  private record: PublicPlayerRecord | null = null;
  private readonly remotePlayers = new Map<string, RemotePlayerState>();

  constructor(callbacks: MpClientCallbacks, auth?: AuthCredentials | null) {
    this.callbacks = callbacks;
    const resolved = auth ?? loadAuth();
    this.playerId = resolved?.playerId ?? '';
    this.token = resolved?.token ?? '';
    try {
      this.eventCode = localStorageAdapter.getItem(EVENT_CODE_STORAGE_KEY) || null;
    } catch {
      this.eventCode = null;
    }
  }

  public getEventCode(): string | null {
    return this.eventCode;
  }

  public setCredentials(creds: AuthCredentials): void {
    this.playerId = creds.playerId;
    this.token = creds.token;
  }

  public isConnected(): boolean {
    return this.connected;
  }

  public getConfig(): EventConfig | null {
    return this.config;
  }

  public getRecord(): PublicPlayerRecord | null {
    return this.record;
  }

  public getServerNow(): number {
    return Date.now() + this.serverOffsetMs;
  }

  public getRemotePlayers(): RemotePlayerState[] {
    return Array.from(this.remotePlayers.values());
  }

  public connect(
    _profile: TrainerProfile,
    _initialState: GameState,
    _row: number,
    _col: number,
    _facing: Direction,
    wsUrl?: string
  ): void {
    this.disconnect();
    if (!this.playerId || !this.token) {
      this.callbacks.onConnectedChange(false, 1);
      return;
    }
    this.manuallyClosed = false;
    this.reconnectAttempt = 0;
    this.targetUrl =
      wsUrl?.trim() || (typeof window !== 'undefined' ? resolveDefaultWsUrl(window.location) : '');

    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      this.visibilityHandler = () => {
        if (document.visibilityState === 'visible' && !this.manuallyClosed && !this.connected) {
          this.clearReconnectTimer();
          this.reconnectAttempt = 0;
          this.openSocket();
        }
      };
      document.addEventListener('visibilitychange', this.visibilityHandler);
    }

    this.openSocket();
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private scheduleReconnect(): void {
    if (this.manuallyClosed || this.reconnectTimer !== null || !this.targetUrl) return;
    const delay = getReconnectDelayMs(this.reconnectAttempt);
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.manuallyClosed && !this.connected) {
        this.openSocket();
      }
    }, delay);
  }

  private openSocket(): void {
    if (!this.targetUrl || typeof WebSocket === 'undefined' || !this.playerId || !this.token) {
      this.callbacks.onConnectedChange(false, this.remotePlayers.size + 1);
      return;
    }
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    try {
      const ws = new WebSocket(this.targetUrl);
      this.ws = ws;
      ws.onopen = () => {
        ws.send(
          JSON.stringify({
            type: 'auth',
            playerId: this.playerId,
            token: this.token,
          })
        );
      };
      ws.onmessage = (ev) => {
        try {
          this.handleServerMessage(JSON.parse(String(ev.data)) as ServerMessage);
        } catch {
          // Ignore malformed server frames
        }
      };
      ws.onclose = (ev) => {
        if (this.ws === ws) this.ws = null;
        this.connected = false;
        this.callbacks.onConnectedChange(false, this.remotePlayers.size + 1);
        if (ev.code === 4001) {
          this.manuallyClosed = true;
          clearAuth();
          this.callbacks.onAuthFailed?.('Your session was moved to another device. Enter your code to rejoin.');
          return;
        }
        this.scheduleReconnect();
      };
      ws.onerror = () => {
        this.connected = false;
      };
    } catch {
      this.connected = false;
      this.callbacks.onConnectedChange(false, this.remotePlayers.size + 1);
      this.scheduleReconnect();
    }
  }

  private handleServerMessage(msg: ServerMessage): void {
    if (!msg || typeof msg.type !== 'string') return;
    switch (msg.type) {
      case 'auth_ok': {
        this.connected = true;
        this.reconnectAttempt = 0;
        this.record = msg.record;
        this.config = msg.config;
        if (typeof msg.serverNow === 'number') {
          this.serverOffsetMs = msg.serverNow - Date.now();
        }
        if (typeof msg.playerEventCode === 'string' && msg.playerEventCode.length > 0) {
          this.eventCode = msg.playerEventCode;
          try {
            localStorageAdapter.setItem(EVENT_CODE_STORAGE_KEY, msg.playerEventCode);
          } catch {
            // Ignore storage write error
          }
        }
        this.callbacks.onConfig?.(msg.config, msg.serverNow);
        if (this.callbacks.onAuthOk) {
          this.callbacks.onAuthOk(msg.record, msg.activeMatchId ?? null, {
            eventReleased: Boolean(msg.eventReleased),
            eventPaused: Boolean(msg.eventPaused),
            eventPauseReason: msg.eventPauseReason ?? null,
            ...(this.eventCode ? { playerEventCode: this.eventCode } : {}),
          });
        } else if (msg.record.state) {
          this.callbacks.onStateSync(msg.record.state);
        }
        this.callbacks.onModeUpdate?.(msg.record.mode, msg.record.modeExpiresAt ?? null);
        this.callbacks.onPositionCorrected(
          msg.record.pos.row,
          msg.record.pos.col,
          msg.record.pos.facing
        );
        this.callbacks.onConnectedChange(true, this.remotePlayers.size + 1);
        break;
      }
      case 'position_update':
        this.callbacks.onPositionUpdate?.({
          row: msg.row,
          col: msg.col,
          facing: msg.facing,
          speedLocked: msg.speedLocked,
          outOfBounds: msg.outOfBounds,
          outOfBoundsDirection: msg.outOfBoundsDirection,
          returnDirection: msg.returnDirection,
          warning: msg.warning,
        });
        break;
      case 'mode_update':
        this.callbacks.onModeUpdate?.(msg.mode, msg.expiresAt ?? null);
        break;
      case 'save_ok':
        this.callbacks.onSaveOk?.(msg.version);
        break;
      case 'save_conflict':
        if (this.callbacks.onSaveConflict) {
          this.callbacks.onSaveConflict(msg.version, msg.state);
        } else if (msg.state) {
          this.callbacks.onStateSync(msg.state, 'Loaded newer server save.');
        }
        break;
      case 'players': {
        this.remotePlayers.clear();
        for (const p of msg.players) {
          if (p.playerId !== this.playerId) {
            this.remotePlayers.set(p.playerId, nearbyToRemote(p));
          }
        }
        this.callbacks.onRemotePlayersChanged(this.getRemotePlayers());
        this.callbacks.onConnectedChange(this.connected, this.remotePlayers.size + 1);
        break;
      }
      case 'pvp_invite':
        this.callbacks.onPvpInvite(msg.fromName, msg.challengeId, msg.expiresAt);
        break;
      case 'pvp_team_select':
        this.callbacks.onPvpTeamSelect?.(msg);
        break;
      case 'match_start':
        this.callbacks.onPvpMatchStart?.(msg);
        break;
      case 'turn_result':
        this.callbacks.onPvpTurnResult?.(msg);
        break;
      case 'pvp_switch_update':
        this.callbacks.onPvpSwitchUpdate?.(msg);
        break;
      case 'pvp_state':
        this.callbacks.onPvpState?.(msg);
        break;
      case 'gym_ticket':
        this.callbacks.onGymTicket?.({
          ticketId: msg.ticketId,
          gymId: msg.gymId,
          badgeId: msg.badgeId,
          trainerSlug: msg.trainerSlug,
          team: msg.team,
          issuedAt: msg.issuedAt,
          expiresAt: msg.expiresAt,
        });
        break;
      case 'gym_denied':
        this.callbacks.onGymDenied?.(msg.reason);
        break;
      case 'badge_granted':
        this.callbacks.onBadgeGranted?.({
          gymId: msg.gymId,
          badgeId: msg.badgeId,
          total: msg.total,
          qualified: msg.qualified,
          qualifiedAt: msg.qualifiedAt,
        });
        break;
      case 'gym_loss_recorded':
        this.callbacks.onGymLossRecorded?.({
          gymId: msg.gymId,
          badgeId: msg.badgeId,
          cooldownUntil: msg.cooldownUntil,
          hint: msg.hint,
        });
        break;
      case 'league_update':
        this.callbacks.onLeagueUpdate?.({
          bracket: msg.bracket,
          myMatch: msg.myMatch,
          roundEndsAt: msg.roundEndsAt,
        });
        break;
      case 'tutorial_update':
        this.callbacks.onTutorialUpdate?.(msg);
        break;
      case 'config_update':
        this.config = msg.config;
        this.callbacks.onConfigUpdate?.(msg);
        break;
      case 'cooldowns_update':
        this.callbacks.onCooldownsUpdate?.(msg.cooldowns);
        break;
      case 'badge_revoked':
        this.callbacks.onBadgeRevoked?.(msg);
        break;
      case 'notice':
        this.callbacks.onRuleError(msg.text);
        break;
      case 'error':
        if (msg.code === 'auth_failed') {
          this.manuallyClosed = true;
          clearAuth();
          this.callbacks.onAuthFailed?.(msg.message);
          this.disconnect();
          return;
        }
        if (msg.code === 'save_rejected') {
          this.callbacks.onSaveRejected?.(msg.message);
        }
        if (
          msg.code === 'ticket_invalid' ||
          msg.code === 'ticket_not_owned' ||
          msg.code === 'ticket_used' ||
          msg.code === 'ticket_expired' ||
          msg.code === 'badge_already_held' ||
          msg.code === 'battle_too_short'
        ) {
          this.callbacks.onGymError?.(msg.code, msg.message);
        }
        this.callbacks.onRuleError(msg.message);
        break;
    }
  }

  private sendWs(payload: Record<string, unknown>): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    }
  }

  public sendMove(row: number, col: number, facing: Direction): void {
    this.sendWs({ type: 'step', row, col, facing });
  }

  public sendPosition(lat: number, lon: number, accuracy: number): void {
    this.sendWs({ type: 'position', lat, lon, accuracy });
  }

  public sendProfileUpdate(_profile: TrainerProfile): void {
    // Saved via commitSave() in GameHud.
  }

  public sendStateSync(state: GameState, version = 0): void {
    this.sendWs({ type: 'sync_state', version, state });
  }

  public sendChallenge(targetPlayerId: string): void {
    this.sendWs({ type: 'pvp_challenge', targetPlayerId });
  }

  public sendPvpReply(challengeId: string, accept: boolean): void {
    this.sendWs({ type: 'pvp_reply', challengeId, accept });
  }

  public sendPvpTeam(matchId: string, partyIdx: number[]): void {
    this.sendWs({ type: 'pvp_team', matchId, partyIdx });
  }

  public sendPvpAction(matchId: string, turn: number, action: ClientPvpAction): void {
    this.sendWs({ type: 'pvp_action', matchId, turn, action });
  }

  public sendPvpSwitch(matchId: string, partyIdx: number): void {
    this.sendWs({ type: 'pvp_switch', matchId, partyIdx });
  }

  public sendGymEnter(code: string): void {
    this.sendWs({ type: 'gym_enter', code: code.trim().toUpperCase() });
  }

  public sendGymResult(ticketId: string, won: boolean): void {
    this.sendWs({ type: 'gym_result', ticketId, won });
  }

  public sendLeagueCheckin(code: string): void {
    this.sendWs({ type: 'league_checkin', code: code.trim().toUpperCase() });
  }

  public sendLeagueTeam(picks: LeagueTeamPick[]): void {
    this.sendWs({ type: 'league_team', picks });
  }

  public sendTutorialAction(
    action:
      | 'pick_starter'
      | 'complete_walk'
      | 'complete_catch'
      | 'complete_trainer'
      | 'agree_safety'
      | 'ack_release'
  ): void {
    this.sendWs({ type: 'tutorial_action', action });
  }

  public disconnect(): void {
    this.manuallyClosed = true;
    this.clearReconnectTimer();
    if (this.visibilityHandler && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.visibilityHandler);
      this.visibilityHandler = null;
    }
    if (this.ws) {
      const socket = this.ws;
      this.ws = null;
      try {
        socket.close();
      } catch {
        // Ignore close errors
      }
    }
    this.connected = false;
    this.remotePlayers.clear();
  }
}
