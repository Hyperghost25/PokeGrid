import {
  MAX_MESSAGE_BYTES,
  type ClientMessage,
  type ClientPvpAction,
  type EventConfig,
  type LeagueTeamPick,
  type PlayerBadge,
} from '../shared/protocol.ts';
import type { FireRedDatabase, MonInstance } from '../client/src/data/fireredTypes.ts';
import type { GameState } from '../client/src/core/gameState.ts';
import { GAME_SAVE_VERSION, parseGameState } from '../client/src/core/persistence.ts';
import type { Direction } from '../client/src/types.ts';

export type ValidationResult =
  | { ok: true; msg: ClientMessage }
  | { ok: false; reason: string };

export type SaveValidationResult =
  | { ok: true; sanitizedState: GameState }
  | { ok: false; reason: string; message: string };

const DIRECTIONS = new Set<string>(['down', 'up', 'left', 'right']);
const STATUSES = new Set<string>(['ok', 'psn', 'par', 'slp', 'frz', 'brn', 'fnt']);

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isNonEmptyString(v: unknown, maxLen = 128): v is string {
  return typeof v === 'string' && v.trim().length > 0 && v.length <= maxLen;
}

function isNonNegInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0;
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function isIntInRange(v: unknown, min: number, max: number): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
}

function isDirection(v: unknown): v is Direction {
  return typeof v === 'string' && DIRECTIONS.has(v);
}

function isValidMon(v: unknown): v is MonInstance {
  if (!isPlainObject(v)) return false;
  return (
    typeof v.species === 'string' &&
    typeof v.name === 'string' &&
    Array.isArray(v.types) && v.types.length === 2 && v.types.every(isNonNegInt) &&
    isNonNegInt(v.level) && v.level >= 1 && v.level <= 100 &&
    isNonNegInt(v.exp) &&
    isNonNegInt(v.nature) && isNonNegInt(v.ability) &&
    Array.isArray(v.ivs) && v.ivs.length === 6 && v.ivs.every(isNonNegInt) &&
    Array.isArray(v.evs) && v.evs.length === 6 && v.evs.every(isNonNegInt) &&
    isFiniteNumber(v.hp) && v.hp >= 0 &&
    isFiniteNumber(v.maxHp) && v.maxHp > 0 &&
    v.hp <= v.maxHp &&
    isFiniteNumber(v.atk) && isFiniteNumber(v.def) && isFiniteNumber(v.spd) &&
    isFiniteNumber(v.spAtk) && isFiniteNumber(v.spDef) &&
    (v.gender === 'M' || v.gender === 'F' || v.gender === '-') &&
    typeof v.status === 'string' && STATUSES.has(v.status) &&
    isNonNegInt(v.sleepTurns) &&
    typeof v.isShiny === 'boolean' &&
    (v.heldItem === null || typeof v.heldItem === 'string') &&
    Array.isArray(v.moves) && v.moves.length <= 4 &&
    v.moves.every((m) => isPlainObject(m) && isNonNegInt(m.moveId) && typeof m.name === 'string') &&
    Array.isArray(v.statStages) && v.statStages.length === 6 && v.statStages.every(isNonNegInt)
  );
}

function parsePvpAction(v: unknown): ClientPvpAction | null {
  if (!isPlainObject(v) || typeof v.kind !== 'string') return null;
  if (v.kind === 'forfeit') return { kind: 'forfeit' };
  if (v.kind === 'move' && isIntInRange(v.moveIdx, 0, 3)) {
    return { kind: 'move', moveIdx: v.moveIdx };
  }
  if (v.kind === 'switch' && isIntInRange(v.partyIdx, 0, 5)) {
    return { kind: 'switch', partyIdx: v.partyIdx };
  }
  return null;
}

function rawToBuffer(raw: string | Buffer | ArrayBuffer | Buffer[]): Buffer {
  if (typeof raw === 'string') return Buffer.from(raw, 'utf8');
  if (Buffer.isBuffer(raw)) return raw;
  if (Array.isArray(raw)) return Buffer.concat(raw);
  return Buffer.from(raw);
}

export function validateClientMessage(raw: string | Buffer | ArrayBuffer | Buffer[]): ValidationResult {
  const buf = rawToBuffer(raw);
  if (buf.length === 0 || buf.length > MAX_MESSAGE_BYTES) {
    return { ok: false, reason: 'message_size' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(buf.toString('utf8'));
  } catch {
    return { ok: false, reason: 'invalid_json' };
  }

  if (!isPlainObject(parsed) || typeof parsed.type !== 'string') {
    return { ok: false, reason: 'invalid_envelope' };
  }

  switch (parsed.type) {
    case 'auth':
      if (!isNonEmptyString(parsed.playerId, 64) || !isNonEmptyString(parsed.token, 256)) {
        return { ok: false, reason: 'invalid_auth' };
      }
      return { ok: true, msg: { type: 'auth', playerId: parsed.playerId.trim(), token: parsed.token } };

    case 'sync_state':
      if (!isIntInRange(parsed.version, 0, 1_000_000_000) || !isPlainObject(parsed.state)) {
        return { ok: false, reason: 'invalid_sync_state' };
      }
      return { ok: true, msg: { type: 'sync_state', version: parsed.version, state: parsed.state as unknown as GameState } };

    case 'position':
      if (
        !isFiniteNumber(parsed.lat) ||
        !isFiniteNumber(parsed.lon) ||
        !isFiniteNumber(parsed.accuracy) ||
        parsed.lat < -90 ||
        parsed.lat > 90 ||
        parsed.lon < -180 ||
        parsed.lon > 180 ||
        parsed.accuracy < 0
      ) {
        return { ok: false, reason: 'invalid_position' };
      }
      return {
        ok: true,
        msg: { type: 'position', lat: parsed.lat, lon: parsed.lon, accuracy: parsed.accuracy },
      };

    case 'step':
      if (!isIntInRange(parsed.row, -100_000, 100_000) || !isIntInRange(parsed.col, -100_000, 100_000) || !isDirection(parsed.facing)) {
        return { ok: false, reason: 'invalid_step' };
      }
      return {
        ok: true,
        msg: { type: 'step', row: parsed.row, col: parsed.col, facing: parsed.facing },
      };

    case 'gym_enter':
      if (!isNonEmptyString(parsed.code, 32)) return { ok: false, reason: 'invalid_gym_enter' };
      return { ok: true, msg: { type: 'gym_enter', code: parsed.code.trim() } };

    case 'gym_result':
      if (!isNonEmptyString(parsed.ticketId, 64) || typeof parsed.won !== 'boolean') {
        return { ok: false, reason: 'invalid_gym_result' };
      }
      return { ok: true, msg: { type: 'gym_result', ticketId: parsed.ticketId, won: parsed.won } };

    case 'heal_at_centre':
      if (
        !isNonEmptyString(parsed.buildingId, 64) &&
        !isIntInRange(parsed.buildingId, 0, 1_000_000)
      ) {
        return { ok: false, reason: 'invalid_heal_at_centre' };
      }
      return { ok: true, msg: { type: 'heal_at_centre', buildingId: parsed.buildingId } };

    case 'pvp_challenge':
      if (!isNonEmptyString(parsed.targetPlayerId, 64)) {
        return { ok: false, reason: 'invalid_pvp_challenge' };
      }
      return { ok: true, msg: { type: 'pvp_challenge', targetPlayerId: parsed.targetPlayerId } };

    case 'pvp_reply':
      if (!isNonEmptyString(parsed.challengeId, 64) || typeof parsed.accept !== 'boolean') {
        return { ok: false, reason: 'invalid_pvp_reply' };
      }
      return { ok: true, msg: { type: 'pvp_reply', challengeId: parsed.challengeId, accept: parsed.accept } };

    case 'pvp_team': {
      if (
        !isNonEmptyString(parsed.matchId, 64) ||
        !Array.isArray(parsed.partyIdx) ||
        parsed.partyIdx.length < 1 ||
        parsed.partyIdx.length > 3 ||
        !parsed.partyIdx.every((idx) => isIntInRange(idx, 0, 5))
      ) {
        return { ok: false, reason: 'invalid_pvp_team' };
      }
      return { ok: true, msg: { type: 'pvp_team', matchId: parsed.matchId, partyIdx: parsed.partyIdx } };
    }

    case 'pvp_action': {
      const action = parsePvpAction(parsed.action);
      if (!isNonEmptyString(parsed.matchId, 64) || !isIntInRange(parsed.turn, 1, 10_000) || !action) {
        return { ok: false, reason: 'invalid_pvp_action' };
      }
      return {
        ok: true,
        msg: { type: 'pvp_action', matchId: parsed.matchId, turn: parsed.turn, action },
      };
    }

    case 'pvp_switch':
      if (!isNonEmptyString(parsed.matchId, 64) || !isIntInRange(parsed.partyIdx, 0, 5)) {
        return { ok: false, reason: 'invalid_pvp_switch' };
      }
      return { ok: true, msg: { type: 'pvp_switch', matchId: parsed.matchId, partyIdx: parsed.partyIdx } };

    case 'league_checkin':
      if (!isNonEmptyString(parsed.code, 32)) return { ok: false, reason: 'invalid_league_checkin' };
      return { ok: true, msg: { type: 'league_checkin', code: parsed.code.trim() } };

    case 'league_team': {
      if (Array.isArray(parsed.picks)) {
        if (parsed.picks.length < 1 || parsed.picks.length > 3) {
          return { ok: false, reason: 'invalid_league_team' };
        }
        const picks: LeagueTeamPick[] = [];
        for (const item of parsed.picks) {
          if (!isPlainObject(item)) return { ok: false, reason: 'invalid_league_team' };
          if (item.source === 'party' && isIntInRange(item.idx, 0, 5)) {
            picks.push({ source: 'party', idx: item.idx });
          } else if (item.source === 'box' && isIntInRange(item.idx, 0, 59)) {
            picks.push({ source: 'box', idx: item.idx });
          } else {
            return { ok: false, reason: 'invalid_league_team' };
          }
        }
        return { ok: true, msg: { type: 'league_team', picks } };
      }
      if (
        !Array.isArray(parsed.partyIdx) ||
        parsed.partyIdx.length < 1 ||
        parsed.partyIdx.length > 3 ||
        !parsed.partyIdx.every((idx) => isIntInRange(idx, 0, 5))
      ) {
        return { ok: false, reason: 'invalid_league_team' };
      }
      return {
        ok: true,
        msg: {
          type: 'league_team',
          partyIdx: [...parsed.partyIdx],
        },
      };
    }

    case 'tutorial_action': {
      const allowed = new Set([
        'pick_starter',
        'complete_walk',
        'complete_catch',
        'complete_trainer',
        'agree_safety',
        'ack_release',
      ]);
      if (typeof parsed.action !== 'string' || !allowed.has(parsed.action)) {
        return { ok: false, reason: 'invalid_tutorial_action' };
      }
      return {
        ok: true,
        msg: {
          type: 'tutorial_action',
          action: parsed.action as Extract<ClientMessage, { type: 'tutorial_action' }>['action'],
        },
      };
    }

    default:
      return { ok: false, reason: 'unknown_type' };
  }
}

export function buildMoveLegalityIndex(db: FireRedDatabase): Map<string, Set<number>> {
  const index = new Map<string, Set<number>>();
  const speciesEntries = Object.values(db.species);

  for (const sp of speciesEntries) {
    const allowed = new Set<number>();
    for (const [, moveId] of sp.learnset ?? []) {
      allowed.add(moveId);
    }
    for (const moveId of sp.tmhm ?? []) {
      allowed.add(moveId);
    }
    for (const moveId of sp.tutor ?? []) {
      allowed.add(moveId);
    }
    if ((sp.learnset?.length ?? 0) === 0 && db.moves['33']) {
      allowed.add(33);
    }
    index.set(sp.slug, allowed);
  }

  // Propagate pre-evolution legal moves forward so evolved mons keep inherited moves.
  let changed = true;
  while (changed) {
    changed = false;
    for (const sp of speciesEntries) {
      const fromSet = index.get(sp.slug);
      if (!fromSet) continue;
      for (const evo of sp.evolutions ?? []) {
        const targetSlug = evo[2];
        const targetSet = index.get(targetSlug);
        if (!targetSet) continue;
        for (const moveId of fromSet) {
          if (!targetSet.has(moveId)) {
            targetSet.add(moveId);
            changed = true;
          }
        }
      }
    }
  }

  return index;
}

export function getLevelCapForBadges(config: EventConfig, badgeCount: number): number {
  const caps = config.levelCaps;
  if (!Array.isArray(caps) || caps.length === 0) return 100;
  const idx = Math.max(0, Math.min(badgeCount, caps.length - 1));
  return caps[idx];
}

export function validateSaveState(
  candidateState: unknown,
  prevState: GameState | null,
  recordBadges: PlayerBadge[],
  config: EventConfig,
  db: FireRedDatabase,
  legalMoves: Map<string, Set<number>>
): SaveValidationResult {
  let parsed: GameState | null = null;
  try {
    parsed = parseGameState(JSON.stringify({ version: GAME_SAVE_VERSION, state: candidateState }));
  } catch {
    return { ok: false, reason: 'invalid_save_schema', message: 'Save failed schema validation.' };
  }
  if (!parsed) {
    return { ok: false, reason: 'invalid_save_schema', message: 'Save failed schema validation.' };
  }

  const maxBoxSize = config.maxBoxSize ?? 60;
  const maxNewCreatures = config.maxNewCreaturesPerSave ?? 1;

  if (parsed.party.length < 1 || parsed.party.length > 6) {
    return { ok: false, reason: 'invalid_party_size', message: 'Party must contain 1 to 6 creatures.' };
  }

  const boxRaw: unknown = parsed.pcBox;
  if (boxRaw !== undefined) {
    if (!Array.isArray(boxRaw)) {
      return { ok: false, reason: 'invalid_box', message: 'PC box must be a list.' };
    }
    if (boxRaw.length > maxBoxSize) {
      return { ok: false, reason: 'box_too_large', message: `PC box cannot exceed ${maxBoxSize} creatures.` };
    }
    if (!boxRaw.every(isValidMon)) {
      return { ok: false, reason: 'invalid_box_mon', message: 'PC box contains an invalid creature entry.' };
    }
  }
  const pcBox = parsed.pcBox ?? [];

  if ((parsed.bag.capsules.master_ball ?? 0) > 0 || (parsed.bag.items.master_ball ?? 0) > 0) {
    return { ok: false, reason: 'master_ball_not_allowed', message: 'Master Balls are not permitted.' };
  }

  const levelCap = getLevelCapForBadges(config, recordBadges.length);
  const prevLevelCounts = new Map<string, number>();
  if (prevState) {
    for (const mon of [...prevState.party, ...(prevState.pcBox ?? [])]) {
      const key = `${mon.species}:${mon.level}`;
      prevLevelCounts.set(key, (prevLevelCounts.get(key) ?? 0) + 1);
    }
  }

  const allMons = [...parsed.party, ...pcBox];
  for (const mon of allMons) {
    if (!db.species[mon.species]) {
      return { ok: false, reason: 'unknown_species', message: `Unknown species '${mon.species}'.` };
    }
    if (mon.level > levelCap) {
      const key = `${mon.species}:${mon.level}`;
      const unchanged = prevLevelCounts.get(key) ?? 0;
      if (unchanged <= 0) {
        return {
          ok: false,
          reason: 'level_above_cap',
          message: `${mon.name} (Lv.${mon.level}) exceeds the current level cap (Lv.${levelCap}).`,
        };
      }
      prevLevelCounts.set(key, unchanged - 1);
    }
    if (mon.moves.length > 4) {
      return { ok: false, reason: 'too_many_moves', message: `${mon.name} has more than 4 moves.` };
    }
    const allowedMoves = legalMoves.get(mon.species);
    for (const mv of mon.moves) {
      if (!allowedMoves || !allowedMoves.has(mv.moveId)) {
        return {
          ok: false,
          reason: 'illegal_move',
          message: `${mon.name} cannot legally learn move #${mv.moveId}.`,
        };
      }
    }
  }

  if (prevState) {
    const prevTotal = prevState.party.length + (prevState.pcBox?.length ?? 0);
    const nextTotal = parsed.party.length + pcBox.length;
    if (nextTotal - prevTotal > maxNewCreatures) {
      return {
        ok: false,
        reason: 'too_many_new_creatures',
        message: `At most ${maxNewCreatures} new creature may be added per save.`,
      };
    }
  }

  // Strip/overwrite client-claimed badges and any injected qualifiedAt field.
  const badgeByGymId = new Map<string, string>();
  for (const gym of config.gyms ?? []) {
    if (gym && typeof gym.gymId === 'string' && typeof gym.badgeId === 'string') {
      badgeByGymId.set(gym.gymId, gym.badgeId);
    }
  }
  const earnedIds = new Set<string>();
  for (const b of recordBadges) {
    earnedIds.add(b.gymId);
    const mapped = badgeByGymId.get(b.gymId);
    if (mapped) earnedIds.add(mapped);
  }
  const sanitized = parsed as GameState & Record<string, unknown>;
  delete sanitized.qualifiedAt;
  sanitized.badges = parsed.badges.map((b) => ({
    id: b.id,
    name: b.name,
    zone: b.zone,
    earned: earnedIds.has(b.id),
  }));

  return { ok: true, sanitizedState: sanitized };
}
