import type { GameState } from '../core/gameState.ts';
import type { TrainerProfile } from '../trainerProfile.ts';
import type { Direction } from '../types.ts';

export interface RemotePlayerState {
  playerId: string;
  name: string;
  archetype: string;
  gender: 'boy' | 'girl';
  hairId: string;
  headgearId: string;
  ramps?: TrainerProfile['ramps'] | null;
  row: number;
  col: number;
  facing: Direction;
}

export interface ServerWildEncounter {
  encounterId: string;
  species: string;
  speciesId: number;
  level: number;
  moves: number[];
  seed: number;
  terrain: string;
}

export interface MpClientCallbacks {
  onConnectedChange: (online: boolean, count: number) => void;
  onStateSync: (state: GameState, message?: string) => void;
  onPositionCorrected: (row: number, col: number, facing: Direction) => void;
  onRemotePlayersChanged: (players: RemotePlayerState[]) => void;
  onServerWildEncounter: (enc: ServerWildEncounter) => void;
  onPvpInvite: (fromName: string, roomCode: string) => void;
  onRuleError: (message: string) => void;
}

export class MultiplayerClient {
  public readonly playerId: string;
  private ws: WebSocket | null = null;
  private bc: BroadcastChannel | null = null;
  private connected = false;
  private readonly remotePlayers = new Map<string, RemotePlayerState>();

  constructor(private readonly callbacks: MpClientCallbacks) {
    const key = 'pokegrid-mp-player-id';
    let existing = typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
    if (!existing) {
      existing =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `pg-${Math.random().toString(36).slice(2, 10)}`;
      try {
        localStorage?.setItem(key, existing);
      } catch {
        // Ignore storage errors
      }
    }
    this.playerId = existing;
  }

  public isConnected(): boolean {
    return this.connected;
  }

  public getRemotePlayers(): RemotePlayerState[] {
    return Array.from(this.remotePlayers.values());
  }

  public connect(
    profile: TrainerProfile,
    initialState: GameState,
    row: number,
    col: number,
    facing: Direction,
    wsUrl?: string
  ): void {
    this.disconnect();

    if (typeof BroadcastChannel !== 'undefined') {
      this.bc = new BroadcastChannel('pokegrid-world-v1');
      this.bc.onmessage = (ev) => this.handleLocalBroadcast(ev.data);
      this.bc.postMessage({
        type: 'player_joined',
        player: {
          playerId: this.playerId,
          name: profile.name,
          archetype: profile.archetype,
          gender: profile.gender,
          hairId: profile.hairId,
          headgearId: profile.headgearId,
          ramps: profile.ramps,
          row,
          col,
          facing,
        },
      });
    }

    const url =
      wsUrl?.trim() ||
      (typeof window !== 'undefined'
        ? `${window.location.protocol === 'https:' ? 'wss' : 'ws'}://${window.location.hostname}:5177`
        : '');

    if (!url || typeof WebSocket === 'undefined') return;

    try {
      const ws = new WebSocket(url);
      this.ws = ws;
      ws.onopen = () => {
        this.connected = true;
        ws.send(
          JSON.stringify({
            type: 'auth',
            playerId: this.playerId,
            profile,
            initialState,
            row,
            col,
            facing,
          })
        );
      };
      ws.onmessage = (ev) => {
        try {
          this.handleServerMessage(JSON.parse(String(ev.data)));
        } catch {
          // Ignore malformed frames
        }
      };
      ws.onclose = () => {
        this.connected = false;
        this.callbacks.onConnectedChange(false, this.remotePlayers.size + 1);
      };
      ws.onerror = () => {
        this.connected = false;
      };
    } catch {
      this.connected = false;
    }
  }

  private handleLocalBroadcast(msg: Record<string, unknown>): void {
    if (!msg) return;
    if (msg.type === 'player_joined' && msg.player) {
      const p = msg.player as RemotePlayerState;
      if (p.playerId === this.playerId) return;
      this.remotePlayers.set(p.playerId, p);
      this.callbacks.onRemotePlayersChanged(this.getRemotePlayers());
      this.callbacks.onConnectedChange(this.connected, this.remotePlayers.size + 1);
    } else if (msg.type === 'player_moved' && typeof msg.playerId === 'string') {
      if (msg.playerId === this.playerId) return;
      const p = this.remotePlayers.get(msg.playerId);
      if (p) {
        p.row = Number(msg.row);
        p.col = Number(msg.col);
        p.facing = (msg.facing as Direction) ?? p.facing;
        this.callbacks.onRemotePlayersChanged(this.getRemotePlayers());
      }
    } else if (msg.type === 'player_left' && typeof msg.playerId === 'string') {
      if (this.remotePlayers.delete(msg.playerId)) {
        this.callbacks.onRemotePlayersChanged(this.getRemotePlayers());
        this.callbacks.onConnectedChange(this.connected, this.remotePlayers.size + 1);
      }
    }
  }

  private handleServerMessage(msg: Record<string, unknown>): void {
    if (!msg || typeof msg.type !== 'string') return;
    switch (msg.type) {
      case 'auth_ok': {
        this.connected = true;
        if (Array.isArray(msg.peers)) {
          this.remotePlayers.clear();
          for (const p of msg.peers as RemotePlayerState[]) {
            if (p.playerId !== this.playerId) this.remotePlayers.set(p.playerId, p);
          }
          this.callbacks.onRemotePlayersChanged(this.getRemotePlayers());
        }
        if (msg.state) {
          this.callbacks.onStateSync(msg.state as GameState);
        }
        if (typeof msg.row === 'number' && typeof msg.col === 'number') {
          this.callbacks.onPositionCorrected(msg.row, msg.col, (msg.facing as Direction) ?? 'down');
        }
        this.callbacks.onConnectedChange(true, this.remotePlayers.size + 1);
        break;
      }
      case 'player_joined':
      case 'player_updated': {
        const p = msg.player as RemotePlayerState;
        if (p && p.playerId !== this.playerId) {
          this.remotePlayers.set(p.playerId, p);
          this.callbacks.onRemotePlayersChanged(this.getRemotePlayers());
          this.callbacks.onConnectedChange(this.connected, this.remotePlayers.size + 1);
        }
        break;
      }
      case 'player_moved': {
        const pid = String(msg.playerId ?? '');
        const p = this.remotePlayers.get(pid);
        if (p) {
          p.row = Number(msg.row);
          p.col = Number(msg.col);
          p.facing = (msg.facing as Direction) ?? p.facing;
          this.callbacks.onRemotePlayersChanged(this.getRemotePlayers());
        }
        break;
      }
      case 'player_left': {
        const pid = String(msg.playerId ?? '');
        if (this.remotePlayers.delete(pid)) {
          this.callbacks.onRemotePlayersChanged(this.getRemotePlayers());
          this.callbacks.onConnectedChange(this.connected, this.remotePlayers.size + 1);
        }
        break;
      }
      case 'pos_correct':
        this.callbacks.onPositionCorrected(
          Number(msg.row),
          Number(msg.col),
          (msg.facing as Direction) ?? 'down'
        );
        break;
      case 'wild_encounter':
        if (msg.encounter) {
          this.callbacks.onServerWildEncounter(msg.encounter as ServerWildEncounter);
        }
        break;
      case 'state_sync':
        if (msg.state) {
          this.callbacks.onStateSync(msg.state as GameState, typeof msg.message === 'string' ? msg.message : undefined);
        }
        break;
      case 'rule_error':
        if (typeof msg.message === 'string') this.callbacks.onRuleError(msg.message);
        break;
      case 'pvp_invite':
        this.callbacks.onPvpInvite(String(msg.fromName ?? 'TRAINER'), String(msg.room ?? 'GRID'));
        break;
    }
  }

  private sendWs(payload: Record<string, unknown>): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    }
  }

  public sendMove(row: number, col: number, facing: Direction): void {
    this.sendWs({ type: 'move', row, col, facing });
    this.bc?.postMessage({ type: 'player_moved', playerId: this.playerId, row, col, facing });
  }

  public sendProfileUpdate(profile: TrainerProfile): void {
    this.sendWs({ type: 'profile_update', profile });
  }

  public sendStateSync(state: GameState): void {
    this.sendWs({ type: 'sync_state', state });
  }

  public sendChallenge(targetPlayerId: string): void {
    this.sendWs({ type: 'pvp_challenge', targetPlayerId });
  }

  public disconnect(): void {
    this.bc?.postMessage({ type: 'player_left', playerId: this.playerId });
    this.bc?.close();
    this.bc = null;
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // Ignore
      }
      this.ws = null;
    }
    this.connected = false;
    this.remotePlayers.clear();
  }
}
