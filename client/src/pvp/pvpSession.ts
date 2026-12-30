import type { FireRedDatabase, MonInstance, MonMoveSlot } from '../data/fireredTypes.ts';
import type { BattleVisualEvent } from '../core/battleEvents.ts';
import {
  applyAuthenticEndOfTurnEffects,
  executeAuthenticMove,
  getStruggleMove,
  resolvePreMove,
} from '../core/battleEngine.ts';
import {
  applySwitchInEffects,
  createBattleFieldState,
  createDefaultVolatile,
  handleSwitchOut,
  type BattleFieldState,
} from '../core/battleField.ts';
import { createSeededRng } from '../core/rng.ts';
import {
  defaultStatStages,
  getExpForLevel,
  recalculateStats,
  whoGoesFirstAuthentic,
} from '../core/stats.ts';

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
  visualEvents: BattleVisualEvent[];
  winner: 'me' | 'peer' | 'draw' | null;
  myNeedsSwitch: boolean;
  peerNeedsSwitch: boolean;
}

export interface PvpForcedSwitchResult {
  message: string | null;
  events: string[];
  visualEvents: BattleVisualEvent[];
}

function cloneLinkParty(party: MonInstance[]): MonInstance[] {
  return party.slice(0, 6).map((m) => ({
    ...structuredClone(m),
    hp: m.maxHp,
    status: 'ok',
    sleepTurns: 0,
    toxicCounter: 0,
    statStages: defaultStatStages(),
    moves: m.moves.map((mv) => ({ ...mv, pp: mv.maxPp })),
  }));
}

/**
 * Clones a party for PvP/League play, sets every creature to `level`,
 * recomputes stats & HP via core/stats.ts, and restores HP/PP/status.
 * Never mutates the input party.
 */
export function normalizeTeamForPvp(
  db: FireRedDatabase,
  party: MonInstance[],
  level: number
): MonInstance[] {
  const clampedLevel = Math.max(1, Math.min(100, Math.floor(level)));
  return party.map((raw) => {
    const mon = structuredClone(raw);
    mon.level = clampedLevel;
    mon.exp = getExpForLevel(db, mon.species, clampedLevel);
    mon.status = 'ok';
    mon.sleepTurns = 0;
    mon.toxicCounter = 0;
    mon.statStages = defaultStatStages();
    mon.moves = mon.moves.map((mv) => ({ ...mv, pp: mv.maxPp }));
    recalculateStats(db, mon, false);
    mon.hp = mon.maxHp;
    return mon;
  });
}

export function flipVisualEventsForPeer(
  events: ReadonlyArray<BattleVisualEvent>
): BattleVisualEvent[] {
  return events.map((ev) => {
    if ('side' in ev) {
      return { ...ev, side: ev.side === 'player' ? 'enemy' : 'player' } as BattleVisualEvent;
    }
    return { ...ev };
  });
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

function pickMoveSlot(
  db: FireRedDatabase,
  mon: MonInstance,
  field: BattleFieldState,
  fieldSide: 'player' | 'enemy',
  moveIdx: number
): MonMoveSlot {
  const vol = field[fieldSide];
  if (vol.chargingMoveIdx !== null && mon.moves[vol.chargingMoveIdx]) {
    return mon.moves[vol.chargingMoveIdx];
  }
  const slot = mon.moves[moveIdx];
  if (slot && slot.pp > 0) return slot;
  const fallback = mon.moves.find((m) => m.pp > 0);
  return fallback ?? getStruggleMove(db);
}

function withOwnerNames<T>(session: PvpSessionState, fn: () => T): T {
  const myMon = session.myParty[session.myActiveIdx];
  const peerMon = session.peerParty[session.peerActiveIdx];
  const origMyName = myMon?.name;
  const origPeerName = peerMon?.name;
  if (myMon && origMyName !== undefined) {
    myMon.name = `${session.me.name}'s ${origMyName}`;
  }
  if (peerMon && origPeerName !== undefined) {
    peerMon.name = `${session.peer.name}'s ${origPeerName}`;
  }
  try {
    return fn();
  } finally {
    if (myMon && origMyName !== undefined) myMon.name = origMyName;
    if (peerMon && origPeerName !== undefined) peerMon.name = origPeerName;
  }
}

function pushEngineEvents(
  session: PvpSessionState,
  rawEvents: ReadonlyArray<BattleVisualEvent>,
  textEvents: string[],
  visualEvents: BattleVisualEvent[]
): void {
  for (const ev of rawEvents) {
    if (ev.type === 'switchIn') {
      const party = ev.side === 'player' ? session.myParty : session.peerParty;
      const activeIdx = ev.side === 'player' ? session.myActiveIdx : session.peerActiveIdx;
      const baseName = party[activeIdx]?.name ?? ev.name;
      visualEvents.push({ ...ev, name: baseName });
      continue;
    }
    visualEvents.push(ev);
    if (ev.type === 'message' && ev.text) {
      textEvents.push(ev.text);
    } else if (ev.type === 'faint') {
      const faintText = `${ev.name} fainted!`;
      textEvents.push(faintText);
      visualEvents.push({ type: 'message', text: faintText });
    }
  }
}

function performSwitch(
  session: PvpSessionState,
  side: 'me' | 'peer',
  partyIdx: number,
  isForced: boolean,
  db?: FireRedDatabase
): { message: string | null; rawEvents: BattleVisualEvent[] } {
  const party = side === 'me' ? session.myParty : session.peerParty;
  const oppParty = side === 'me' ? session.peerParty : session.myParty;
  const oppActiveIdx = side === 'me' ? session.peerActiveIdx : session.myActiveIdx;
  const currentIdx = side === 'me' ? session.myActiveIdx : session.peerActiveIdx;
  const fieldSide = side === 'me' ? 'player' : 'enemy';
  const prev = party[currentIdx];
  const chosen = party[partyIdx];

  if (!chosen || chosen.hp <= 0) {
    return { message: null, rawEvents: [] };
  }
  if (!isForced && partyIdx === currentIdx) {
    return { message: null, rawEvents: [] };
  }

  if (prev) {
    handleSwitchOut(prev, session.field, fieldSide, false);
  }

  if (side === 'me') {
    session.myActiveIdx = partyIdx;
    session.myNeedsSwitch = false;
  } else {
    session.peerActiveIdx = partyIdx;
    session.peerNeedsSwitch = false;
  }

  const trainerName = side === 'me' ? session.me.name : session.peer.name;
  const message = isForced
    ? `${trainerName} sent out ${trainerName}'s ${chosen.name}!`
    : `${trainerName} withdrew and sent out ${trainerName}'s ${chosen.name}!`;

  const rawEvents: BattleVisualEvent[] = [];
  if (!isForced && prev) {
    rawEvents.push({ type: 'switchOut', side: fieldSide, species: prev.species, name: prev.name });
  }
  rawEvents.push({ type: 'message', text: message });
  rawEvents.push({
    type: 'switchIn',
    side: fieldSide,
    species: chosen.species,
    name: chosen.name,
    level: chosen.level,
    isShiny: chosen.isShiny,
    hp: chosen.hp,
    maxHp: chosen.maxHp,
    status: chosen.status,
    isTrainerSendOut: true,
  });

  if (db) {
    const opp = oppParty[oppActiveIdx];
    if (opp) {
      const switchInEvents = withOwnerNames(session, () =>
        applySwitchInEffects(db, session.field, fieldSide, chosen, opp, null)
      );
      rawEvents.push(...switchInEvents);
    } else {
      session.field[fieldSide] = createDefaultVolatile(chosen);
    }
  } else {
    session.field[fieldSide] = createDefaultVolatile(chosen);
  }

  return { message, rawEvents };
}

export function applyPvpForcedSwitch(
  session: PvpSessionState,
  side: 'me' | 'peer',
  partyIdx: number
): string | null {
  const { message } = performSwitch(session, side, partyIdx, true);
  if (message) {
    session.log.push(message);
  }
  return message;
}

export function applyPvpForcedSwitchDetailed(
  db: FireRedDatabase,
  session: PvpSessionState,
  side: 'me' | 'peer',
  partyIdx: number
): PvpForcedSwitchResult {
  const { message, rawEvents } = performSwitch(session, side, partyIdx, true, db);
  if (!message) {
    return { message: null, events: [], visualEvents: [] };
  }
  const events: string[] = [];
  const visualEvents: BattleVisualEvent[] = [];
  pushEngineEvents(session, rawEvents, events, visualEvents);

  // Check if Spikes KO'd the incoming mon
  const myAlive = firstAliveIdx(session.myParty);
  const peerAlive = firstAliveIdx(session.peerParty);
  if (myAlive === -1 && peerAlive === -1) {
    session.winner = 'draw';
    const msg = 'Double knockout! The Link Battle ended in a draw!';
    events.push(msg);
    visualEvents.push({ type: 'message', text: msg });
  } else if (peerAlive === -1) {
    session.winner = 'me';
    const msg = `${session.me.name} defeated ${session.peer.name} in Link Battle!`;
    events.push(msg);
    visualEvents.push({ type: 'message', text: msg });
  } else if (myAlive === -1) {
    session.winner = 'peer';
    const msg = `${session.peer.name} won the Link Battle!`;
    events.push(msg);
    visualEvents.push({ type: 'message', text: msg });
  } else {
    session.myNeedsSwitch = session.myParty[session.myActiveIdx]!.hp <= 0;
    session.peerNeedsSwitch = session.peerParty[session.peerActiveIdx]!.hp <= 0;
  }

  session.log.push(...events);
  return { message, events, visualEvents };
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
      visualEvents: [],
      winner: session.winner,
      myNeedsSwitch: false,
      peerNeedsSwitch: false,
    };
  }

  const events: string[] = [];
  const visualEvents: BattleVisualEvent[] = [];

  if (myAction.kind === 'forfeit' && peerAction.kind === 'forfeit') {
    session.winner = 'draw';
    const msg = 'Both trainers forfeited! Link Battle ended in a draw.';
    events.push(msg);
    visualEvents.push({ type: 'message', text: msg });
    session.log.push(msg);
    return { events, visualEvents, winner: 'draw', myNeedsSwitch: false, peerNeedsSwitch: false };
  }
  if (myAction.kind === 'forfeit') {
    session.winner = 'peer';
    const msg = `${session.me.name} forfeited the Link Battle!`;
    events.push(msg);
    visualEvents.push({ type: 'message', text: msg });
    session.log.push(msg);
    return { events, visualEvents, winner: 'peer', myNeedsSwitch: false, peerNeedsSwitch: false };
  }
  if (peerAction.kind === 'forfeit') {
    session.winner = 'me';
    const msg = `${session.peer.name} forfeited the Link Battle!`;
    events.push(msg);
    visualEvents.push({ type: 'message', text: msg });
    session.log.push(msg);
    return { events, visualEvents, winner: 'me', myNeedsSwitch: false, peerNeedsSwitch: false };
  }

  const rng = createSeededRng((session.seed + session.turn * 7919) >>> 0);

  // Lock charging creatures (Fly/Dig/Solar Beam) from switching out
  const effMyAction: PvpAction =
    myAction.kind === 'switch' && session.field.player.chargingMoveIdx !== null
      ? { kind: 'move', moveIdx: session.field.player.chargingMoveIdx }
      : myAction;
  const effPeerAction: PvpAction =
    peerAction.kind === 'switch' && session.field.enemy.chargingMoveIdx !== null
      ? { kind: 'move', moveIdx: session.field.enemy.chargingMoveIdx }
      : peerAction;

  // 1. Handle voluntary switches first (FireRed link battle priority)
  if (effMyAction.kind === 'switch') {
    const sw = performSwitch(session, 'me', effMyAction.partyIdx, false, db);
    if (sw.message) pushEngineEvents(session, sw.rawEvents, events, visualEvents);
  }
  if (effPeerAction.kind === 'switch') {
    const sw = performSwitch(session, 'peer', effPeerAction.partyIdx, false, db);
    if (sw.message) pushEngineEvents(session, sw.rawEvents, events, visualEvents);
  }

  const myMon = session.myParty[session.myActiveIdx];
  const peerMon = session.peerParty[session.peerActiveIdx];

  const runSideMove = (side: 'me' | 'peer', moveIdx: number) => {
    const atk = side === 'me' ? session.myParty[session.myActiveIdx] : session.peerParty[session.peerActiveIdx];
    const def = side === 'me' ? session.peerParty[session.peerActiveIdx] : session.myParty[session.myActiveIdx];
    if (!atk || !def || atk.hp <= 0 || def.hp <= 0) return;

    const fieldSide = side === 'me' ? 'player' : 'enemy';
    const move = pickMoveSlot(db, atk, session.field, fieldSide, moveIdx);
    const atkVol = session.field[fieldSide];

    const preEvents: BattleVisualEvent[] = [];
    const canMove = withOwnerNames(session, () =>
      resolvePreMove(db, atk, atkVol, fieldSide, move, session.field, rng, preEvents)
    );
    pushEngineEvents(session, preEvents, events, visualEvents);
    if (!canMove) {
      // Gen 3: failing to act interrupts any two-turn charging move
      atkVol.chargingMoveIdx = null;
      atkVol.semiInvulnerable = null;
      return;
    }

    const res = withOwnerNames(session, () =>
      executeAuthenticMove(db, atk, fieldSide, def, session.field, move, rng)
    );
    pushEngineEvents(session, res.events, events, visualEvents);
  };

  // 2. Execute moves in authentic FireRed speed/priority order
  if (effMyAction.kind === 'move' && effPeerAction.kind === 'move') {
    const myMove = pickMoveSlot(db, myMon, session.field, 'player', effMyAction.moveIdx);
    const peerMove = pickMoveSlot(db, peerMon, session.field, 'enemy', effPeerAction.moveIdx);
    const meFirst = whoGoesFirstAuthentic(
      db,
      { mon: myMon, move: myMove, ability: myMon.ability ?? 0 },
      { mon: peerMon, move: peerMove, ability: peerMon.ability ?? 0 },
      { weather: session.field.weather, weatherActive: true },
      rng
    );
    if (meFirst) {
      runSideMove('me', effMyAction.moveIdx);
      if (peerMon.hp > 0) runSideMove('peer', effPeerAction.moveIdx);
    } else {
      runSideMove('peer', effPeerAction.moveIdx);
      if (myMon.hp > 0) runSideMove('me', effMyAction.moveIdx);
    }
  } else if (effMyAction.kind === 'move') {
    runSideMove('me', effMyAction.moveIdx);
  } else if (effPeerAction.kind === 'move') {
    runSideMove('peer', effPeerAction.moveIdx);
  }

  // 3. End-of-turn weather/status ticks (survivor still receives them if only one fainted)
  if (myMon.hp > 0 || peerMon.hp > 0) {
    const eot = withOwnerNames(session, () =>
      applyAuthenticEndOfTurnEffects(db, myMon, peerMon, session.field, rng)
    );
    pushEngineEvents(session, eot, events, visualEvents);
  }

  // 4. Check faints / win conditions
  const myAlive = firstAliveIdx(session.myParty);
  const peerAlive = firstAliveIdx(session.peerParty);

  if (myAlive === -1 && peerAlive === -1) {
    session.winner = 'draw';
    const msg = 'Double knockout! The Link Battle ended in a draw!';
    events.push(msg);
    visualEvents.push({ type: 'message', text: msg });
  } else if (peerAlive === -1) {
    session.winner = 'me';
    const msg = `${session.me.name} defeated ${session.peer.name} in Link Battle!`;
    events.push(msg);
    visualEvents.push({ type: 'message', text: msg });
  } else if (myAlive === -1) {
    session.winner = 'peer';
    const msg = `${session.peer.name} won the Link Battle!`;
    events.push(msg);
    visualEvents.push({ type: 'message', text: msg });
  } else {
    session.myNeedsSwitch = myMon.hp <= 0;
    session.peerNeedsSwitch = peerMon.hp <= 0;
  }

  session.turn += 1;
  session.log.push(...events);

  return {
    events,
    visualEvents,
    winner: session.winner,
    myNeedsSwitch: session.myNeedsSwitch,
    peerNeedsSwitch: session.peerNeedsSwitch,
  };
}
