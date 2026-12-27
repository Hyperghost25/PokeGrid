import type { FireRedDatabase, MonInstance, MonMoveSlot } from '../data/fireredTypes.ts';
import {
  applyAuthenticEndOfTurnEffects,
  executeAuthenticMove,
  getStruggleMove,
} from '../core/battleEngine.ts';
import {
  createBattleFieldState,
  createDefaultVolatile,
  type BattleFieldState,
} from '../core/battleField.ts';
import { createSeededRng } from '../core/rng.ts';
import { whoGoesFirstAuthentic } from '../core/stats.ts';

export type PvpAction =
  | { kind: 'move'; moveIdx: number }
  | { kind: 'switch'; partyIdx: number }
  | { kind: 'forfeit' };

export interface PvpTrainerSummary {
  name: string;
  archetype: string;
  cardDataUrl?: string;
}

export interface PvpSessionState {
  seed: number;
  turn: number;
  me: PvpTrainerSummary;
  peer: PvpTrainerSummary;
  myParty: MonInstance[];
  peerParty: MonInstance[];
  myActiveIdx: number;
  peerActiveIdx: number;
  field: BattleFieldState;
  winner: 'me' | 'peer' | 'draw' | null;
  myNeedsSwitch: boolean;
  peerNeedsSwitch: boolean;
  log: string[];
}

export interface PvpTurnResult {
  events: string[];
  winner: 'me' | 'peer' | 'draw' | null;
  myNeedsSwitch: boolean;
  peerNeedsSwitch: boolean;
}

function cloneLinkParty(party: MonInstance[]): MonInstance[] {
  return party.slice(0, 6).map((m) => ({
    ...structuredClone(m),
    hp: m.maxHp,
    status: 'ok',
    sleepTurns: 0,
    moves: m.moves.map((mv) => ({ ...mv, pp: mv.maxPp })),
  }));
}

export function createPvpSession(
  seed: number,
  me: PvpTrainerSummary,
  myRawParty: MonInstance[],
  peer: PvpTrainerSummary,
  peerRawParty: MonInstance[]
): PvpSessionState {
  const myParty = cloneLinkParty(myRawParty);
  const peerParty = cloneLinkParty(peerRawParty);
  const myLead = myParty[0];
  const peerLead = peerParty[0];
  const field = createBattleFieldState('building', myLead, peerLead);

  return {
    seed,
    turn: 1,
    me,
    peer,
    myParty,
    peerParty,
    myActiveIdx: 0,
    peerActiveIdx: 0,
    field,
    winner: null,
    myNeedsSwitch: false,
    peerNeedsSwitch: false,
    log: [`Link Battle started: ${me.name} vs ${peer.name}!`],
  };
}

function firstAliveIdx(party: MonInstance[]): number {
  return party.findIndex((m) => m.hp > 0);
}

function pickMoveSlot(db: FireRedDatabase, mon: MonInstance, moveIdx: number): MonMoveSlot {
  const slot = mon.moves[moveIdx];
  if (slot && slot.pp > 0) return slot;
  const fallback = mon.moves.find((m) => m.pp > 0);
  return fallback ?? getStruggleMove(db);
}

export function applyPvpForcedSwitch(
  session: PvpSessionState,
  side: 'me' | 'peer',
  partyIdx: number
): string | null {
  const party = side === 'me' ? session.myParty : session.peerParty;
  const chosen = party[partyIdx];
  if (!chosen || chosen.hp <= 0) return null;
  if (side === 'me') {
    session.myActiveIdx = partyIdx;
    session.myNeedsSwitch = false;
    session.field.player = createDefaultVolatile(chosen);
  } else {
    session.peerActiveIdx = partyIdx;
    session.peerNeedsSwitch = false;
    session.field.enemy = createDefaultVolatile(chosen);
  }
  const trainerName = side === 'me' ? session.me.name : session.peer.name;
  const msg = `${trainerName} sent out ${chosen.name}!`;
  session.log.push(msg);
  return msg;
}

export function resolvePvpTurn(
  db: FireRedDatabase,
  session: PvpSessionState,
  myAction: PvpAction,
  peerAction: PvpAction
): PvpTurnResult {
  if (session.winner) {
    return {
      events: [],
      winner: session.winner,
      myNeedsSwitch: false,
      peerNeedsSwitch: false,
    };
  }

  const events: string[] = [];
  if (myAction.kind === 'forfeit' && peerAction.kind === 'forfeit') {
    session.winner = 'draw';
    events.push('Both trainers forfeited! Link Battle ended in a draw.');
    return { events, winner: 'draw', myNeedsSwitch: false, peerNeedsSwitch: false };
  }
  if (myAction.kind === 'forfeit') {
    session.winner = 'peer';
    events.push(`${session.me.name} forfeited the Link Battle!`);
    return { events, winner: 'peer', myNeedsSwitch: false, peerNeedsSwitch: false };
  }
  if (peerAction.kind === 'forfeit') {
    session.winner = 'me';
    events.push(`${session.peer.name} forfeited the Link Battle!`);
    return { events, winner: 'me', myNeedsSwitch: false, peerNeedsSwitch: false };
  }

  const rng = createSeededRng((session.seed + session.turn * 7919) >>> 0);

  // 1. Handle voluntary switches first (FireRed link battle priority)
  if (myAction.kind === 'switch') {
    const target = session.myParty[myAction.partyIdx];
    if (target && target.hp > 0 && myAction.partyIdx !== session.myActiveIdx) {
      session.myActiveIdx = myAction.partyIdx;
      session.field.player = createDefaultVolatile(target);
      events.push(`${session.me.name} withdrew and sent out ${target.name}!`);
    }
  }
  if (peerAction.kind === 'switch') {
    const target = session.peerParty[peerAction.partyIdx];
    if (target && target.hp > 0 && peerAction.partyIdx !== session.peerActiveIdx) {
      session.peerActiveIdx = peerAction.partyIdx;
      session.field.enemy = createDefaultVolatile(target);
      events.push(`${session.peer.name} withdrew and sent out ${target.name}!`);
    }
  }

  const myMon = session.myParty[session.myActiveIdx];
  const peerMon = session.peerParty[session.peerActiveIdx];

  const runSideMove = (side: 'me' | 'peer', moveIdx: number) => {
    const atk = side === 'me' ? session.myParty[session.myActiveIdx] : session.peerParty[session.peerActiveIdx];
    const def = side === 'me' ? session.peerParty[session.peerActiveIdx] : session.myParty[session.myActiveIdx];
    if (!atk || !def || atk.hp <= 0 || def.hp <= 0) return;
    const move = pickMoveSlot(db, atk, moveIdx);
    const res = executeAuthenticMove(
      db,
      atk,
      side === 'me' ? 'player' : 'enemy',
      def,
      session.field,
      move,
      rng
    );
    for (const ev of res.events) {
      if (ev.type === 'message' && ev.text) events.push(ev.text);
    }
  };

  // 2. Execute moves in authentic FireRed speed/priority order
  if (myAction.kind === 'move' && peerAction.kind === 'move') {
    const myMove = pickMoveSlot(db, myMon, myAction.moveIdx);
    const peerMove = pickMoveSlot(db, peerMon, peerAction.moveIdx);
    const meFirst = whoGoesFirstAuthentic(
      db,
      { mon: myMon, move: myMove, ability: myMon.ability ?? 0 },
      { mon: peerMon, move: peerMove, ability: peerMon.ability ?? 0 },
      { weather: session.field.weather, weatherActive: true },
      rng
    );
    if (meFirst) {
      runSideMove('me', myAction.moveIdx);
      if (peerMon.hp > 0) runSideMove('peer', peerAction.moveIdx);
    } else {
      runSideMove('peer', peerAction.moveIdx);
      if (myMon.hp > 0) runSideMove('me', myAction.moveIdx);
    }
  } else if (myAction.kind === 'move') {
    runSideMove('me', myAction.moveIdx);
  } else if (peerAction.kind === 'move') {
    runSideMove('peer', peerAction.moveIdx);
  }

  // 3. End-of-turn weather/status ticks
  if (myMon.hp > 0 && peerMon.hp > 0) {
    const eot = applyAuthenticEndOfTurnEffects(db, myMon, peerMon, session.field, rng);
    for (const ev of eot) {
      if (ev.type === 'message' && ev.text) events.push(ev.text);
    }
  }

  // 4. Check faints / win conditions
  const myAlive = firstAliveIdx(session.myParty);
  const peerAlive = firstAliveIdx(session.peerParty);

  if (myAlive === -1 && peerAlive === -1) {
    session.winner = 'draw';
    events.push('Double knockout! The Link Battle ended in a draw!');
  } else if (peerAlive === -1) {
    session.winner = 'me';
    events.push(`${session.me.name} defeated ${session.peer.name} in Link Battle!`);
  } else if (myAlive === -1) {
    session.winner = 'peer';
    events.push(`${session.peer.name} won the Link Battle!`);
  } else {
    session.myNeedsSwitch = myMon.hp <= 0;
    session.peerNeedsSwitch = peerMon.hp <= 0;
  }

  session.turn += 1;
  session.log.push(...events);

  return {
    events,
    winner: session.winner,
    myNeedsSwitch: session.myNeedsSwitch,
    peerNeedsSwitch: session.peerNeedsSwitch,
  };
}
