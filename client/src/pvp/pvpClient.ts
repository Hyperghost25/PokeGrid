import type { MonInstance } from '../data/fireredTypes.ts';
import type { PvpAction, PvpTrainerSummary } from './pvpSession.ts';

export type PvpTransportMode = 'auto' | 'local' | 'ws';

export interface PvpRemotePeer {
  peerId: string;
  trainer: PvpTrainerSummary;
  party: MonInstance[];
  seed: number;
}

export interface PvpClientCallbacks {
  onStatus: (status: string) => void;
  onPeerMatched: (peer: PvpRemotePeer, sharedSeed: number) => void;
  onPeerAction: (turn: number, action: PvpAction) => void;
  onPeerSwitch: (partyIdx: number) => void;
  onPeerLeft: () => void;
}

export class PvpLinkClient {
  public readonly peerId =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `peer-${Math.random().toString(36).slice(2, 10)}`;

  private ws: WebSocket | null = null;
  private bc: BroadcastChannel | null = null;
  private roomCode = '';
  private myTrainer: PvpTrainerSummary | null = null;
  private myParty: MonInstance[] = [];
  private mySeed = 0;
  private matchedPeerId: string | null = null;

  constructor(private readonly callbacks: PvpClientCallbacks) {}

  public joinRoom(
    roomCode: string,
    trainer: PvpTrainerSummary,
    party: MonInstance[],
    wsUrl?: string
  ): void {
    this.leave();
    this.roomCode = roomCode.trim().toUpperCase().slice(0, 8) || 'GRID';
    this.myTrainer = trainer;
    this.myParty = structuredClone(party);
    this.mySeed = Math.floor(Math.random() * 0x7fffffff) || 1337;
    this.matchedPeerId = null;

    // 1. Always open BroadcastChannel for instant same-browser cross-tab PVP
    if (typeof BroadcastChannel !== 'undefined') {
      this.bc = new BroadcastChannel(`pokegrid-pvp-${this.roomCode}`);
      this.bc.onmessage = (ev) => this.handleIncoming(ev.data, 'local');
      this.bc.postMessage({
        type: 'peer_hello',
        room: this.roomCode,
        peerId: this.peerId,
        trainer: this.myTrainer,
        party: this.myParty,
        seed: this.mySeed,
      });
    }

    // 2. Also attempt WebSocket relay if available (for multi-device LAN PVP)
    const targetUrl =
      wsUrl?.trim() ||
      (typeof window !== 'undefined'
        ? `${window.location.protocol === 'https:' ? 'wss' : 'ws'}://${window.location.hostname}:5177`
        : '');

    if (targetUrl && typeof WebSocket !== 'undefined') {
      try {
        const ws = new WebSocket(targetUrl);
        this.ws = ws;
        ws.onopen = () => {
          this.callbacks.onStatus(`Connected to relay · Waiting in room ${this.roomCode}...`);
          ws.send(
            JSON.stringify({
              type: 'join',
              room: this.roomCode,
              peerId: this.peerId,
              trainer: this.myTrainer,
              party: this.myParty,
              seed: this.mySeed,
            })
          );
        };
        ws.onmessage = (ev) => {
          try {
            this.handleIncoming(JSON.parse(String(ev.data)), 'ws');
          } catch {
            // Ignore malformed message
          }
        };
        ws.onerror = () => {
          this.callbacks.onStatus(`Waiting in room ${this.roomCode} (Local Tab Link active)...`);
        };
      } catch {
        this.callbacks.onStatus(`Waiting in room ${this.roomCode} (Local Tab Link active)...`);
      }
    } else {
      this.callbacks.onStatus(`Waiting in room ${this.roomCode} (Local Tab Link active)...`);
    }
  }

  private handleIncoming(msg: Record<string, unknown>, _source: 'local' | 'ws'): void {
    if (!msg || msg.peerId === this.peerId) return;
    if (msg.type === 'room_full') {
      this.callbacks.onStatus(`Room ${this.roomCode} is full (2/2 players). Try another code.`);
      return;
    }
    if (msg.type === 'peer_hello' && typeof msg.peerId === 'string') {
      const firstHandshake = this.matchedPeerId !== msg.peerId;
      this.matchedPeerId = msg.peerId;
      if (firstHandshake) {
        // Reply so the first joiner also receives our trainer & party
        this.sendRaw({
          type: 'peer_hello',
          room: this.roomCode,
          peerId: this.peerId,
          trainer: this.myTrainer,
          party: this.myParty,
          seed: this.mySeed,
        });
        const peerSeed = typeof msg.seed === 'number' ? msg.seed : 101;
        const sharedSeed = (this.mySeed ^ peerSeed) >>> 0 || 4242;
        this.callbacks.onPeerMatched(
          {
            peerId: msg.peerId,
            trainer: msg.trainer as PvpTrainerSummary,
            party: msg.party as MonInstance[],
            seed: peerSeed,
          },
          sharedSeed
        );
      }
      return;
    }
    if (msg.type === 'turn_action' && typeof msg.turn === 'number') {
      this.callbacks.onPeerAction(msg.turn, msg.action as PvpAction);
      return;
    }
    if (msg.type === 'forced_switch' && typeof msg.partyIdx === 'number') {
      this.callbacks.onPeerSwitch(msg.partyIdx);
      return;
    }
    if (msg.type === 'peer_left') {
      this.matchedPeerId = null;
      this.callbacks.onPeerLeft();
    }
  }

  private sendRaw(payload: Record<string, unknown>): void {
    if (this.bc) {
      this.bc.postMessage(payload);
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    }
  }

  public sendTurnAction(turn: number, action: PvpAction): void {
    this.sendRaw({
      type: 'turn_action',
      room: this.roomCode,
      peerId: this.peerId,
      turn,
      action,
    });
  }

  public sendForcedSwitch(partyIdx: number): void {
    this.sendRaw({
      type: 'forced_switch',
      room: this.roomCode,
      peerId: this.peerId,
      partyIdx,
    });
  }

  public leave(): void {
    if (this.roomCode) {
      this.sendRaw({ type: 'peer_left', room: this.roomCode, peerId: this.peerId });
    }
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
    this.matchedPeerId = null;
    this.roomCode = '';
  }
}
