import type {
  CatchAttemptResult,
  DamageResult,
  FireRedDatabase,
  MonInstance,
  MonMoveSlot,
  TrainerRecord,
} from '../data/fireredTypes.ts';
import { ABILITY as CONST_ABILITY } from '../data/fireredConstants.ts';
import { TYPE } from '../data/fireredTypes.ts';
import { chooseTrainerBattleAction, chooseWildMove, pickBestSwitchIn, type EnemyBattleAction } from './battleAI.ts';
import {
  applyAuthenticEndOfTurnEffects,
  applyStatStageChange,
  executeAuthenticMove,
  getStruggleMove,
  resolvePreMove,
  tryEscapeBattle,
} from './battleEngine.ts';
import type { BattleVisualEvent } from './battleEvents.ts';
import {
  applySwitchInEffects,
  createBattleFieldState,
  getEffectiveAbility,
  handleSwitchOut,
  weatherHasEffect,
} from './battleField.ts';
import { calculateCatchAttempt, calculateMoveOutcome } from './battle.ts';
import type { GameState } from './gameState.ts';
import { createMon } from './monster.ts';
import { computeWhiteoutMoneyLoss } from './overworld.ts';
import {
  applyExpGainToMon,
  applyItemToMon,
  awardVictoryExp,
  buildTrainerParty,
  pickWildZoneId,
  rollWildEncounter,
  type ExpAwardResult,
  type ItemEffectResult,
} from './progression.ts';
import { EVENT_CONFIG, getLevelCap } from './eventConfig.ts';
import { randomInt, type Rng } from './rng.ts';
import { defaultStatStages, getExpProgressPct, whoGoesFirstAuthentic } from './stats.ts';

export interface BattleStartInfo {
  enemy: MonInstance;
  typeLabel: string;
  events?: BattleVisualEvent[];
  trainer?: TrainerRecord;
}

export type PlayerMoveOutcome =
  | { kind: 'no-pp' }
  | { kind: 'miss' }
  | { kind: 'status' }
  | { kind: 'immune' }
  | { kind: 'hit'; result: DamageResult; exp?: ExpAwardResult; enemyFainted: boolean };

export type EnemyCounterOutcome =
  | { kind: 'no-battle' }
  | { kind: 'all-fainted' }
  | { kind: 'forced-switch' }
  | { kind: 'continued'; moveName: string; result: DamageResult };

export type BallOutcome =
  | { kind: 'no-balls' }
  | { kind: 'caught'; ballSlug: string; caughtName: string; attempt: CatchAttemptResult }
  | { kind: 'broke-free'; attempt: CatchAttemptResult; message: string };

export type PlayerBattleAction =
  | { kind: 'move'; moveIdx: number }
  | { kind: 'switch'; partyIdx: number }
  | { kind: 'item'; itemSlug: string; partyIdx: number; moveIdx?: number }
  | { kind: 'ball'; ballSlug: string }
  | { kind: 'run' };

export type TurnOutcomeStatus =
  | 'continue'
  | 'forced-switch'
  | 'victory'
  | 'caught'
  | 'escaped'
  | 'whiteout'
  | 'rejected';

export interface TurnResolutionResult {
  status: TurnOutcomeStatus;
  events: BattleVisualEvent[];
  message: string;
  prizeMoney?: number;
  whiteoutLoss?: number;
  caughtToBox?: boolean;
}

export function getActiveLead(state: GameState): MonInstance {
  return state.party.find((m) => m.hp > 0) ?? state.party[0];
}

export function getActiveLeadIndex(state: GameState): number {
  const idx = state.party.findIndex((m) => m.hp > 0);
  return idx >= 0 ? idx : 0;
}

export function getTypeLabel(db: FireRedDatabase, mon: MonInstance): string {
  const t1 = db.types[mon.types[0]] ?? 'NORMAL';
  const t2 = db.types[mon.types[1]] ?? 'NORMAL';
  return mon.types[0] === mon.types[1] ? t1 : `${t1}/${t2}`;
}

function effectivenessSuffix(effectiveness: number): string {
  return effectiveness >= 2 ? ' Super effective!' : effectiveness < 1 ? ' Not very effective...' : '';
}

function damageMessage(
  actorPrefix: string,
  actorName: string,
  moveName: string,
  damage: number,
  result: DamageResult,
  critNote: string
): string {
  return `${actorPrefix}${actorName} used ${moveName} (-${damage} HP)!${critNote}${effectivenessSuffix(result.effectiveness)}`;
}

function shakeMessage(attempt: CatchAttemptResult): string {
  if (attempt.shakes === 0) return 'Oh no! The wild creature broke free!';
  if (attempt.shakes === 1) return 'Aww! It appeared to be caught!';
  return 'Gah! It was so close, too!';
}

function buildIntroEvents(
  db: FireRedDatabase,
  lead: MonInstance,
  enemy: MonInstance,
  terrain: string,
  trainer?: TrainerRecord
): BattleVisualEvent[] {
  const isTrainer = Boolean(trainer);
  return [
    { type: 'transition', kind: isTrainer ? 'trainer' : 'wild', terrain },
    {
      type: 'intro',
      isTrainer,
      terrain,
      trainerName: trainer?.name,
      trainerClass: trainer?.class,
      trainerPic: trainer?.pic,
      enemySpecies: enemy.species,
      enemyName: enemy.name,
      enemyLevel: enemy.level,
      enemyShiny: enemy.isShiny,
      enemyHp: enemy.hp,
      enemyMaxHp: enemy.maxHp,
      enemyStatus: enemy.status,
      playerSpecies: lead.species,
      playerName: lead.name,
      playerLevel: lead.level,
      playerShiny: lead.isShiny,
      playerHp: lead.hp,
      playerMaxHp: lead.maxHp,
      playerStatus: lead.status,
      playerExpPct: getExpProgressPct(db, lead),
    },
    { type: 'cry', side: 'enemy', species: enemy.species, mode: 'normal' },
    {
      type: 'message',
      text: isTrainer
        ? `${trainer!.class} ${trainer!.name} sent out ${enemy.name}!`
        : `A wild ${enemy.name} (${getTypeLabel(db, enemy)}) appeared!`,
    },
    { type: 'cry', side: 'player', species: lead.species, mode: lead.hp <= lead.maxHp / 2 || lead.status !== 'ok' ? 'weak' : 'normal' },
  ];
}

/** Start a wild battle; resets all party stat stages and initializes authentic battle field. */
export function beginBattle(
  state: GameState,
  db: FireRedDatabase,
  rng: Rng,
  forcedSpecies?: string,
  forcedLevel?: number,
  terrain = 'grass'
): BattleStartInfo | null {
  if (state.battle) return null;
  const enemy = forcedSpecies
    ? createMon(db, forcedSpecies, forcedLevel ?? 5, undefined, rng)
    : rollWildEncounter(db, pickWildZoneId(rng), rng);

  for (const m of state.party) {
    m.statStages = defaultStatStages();
  }
  const lead = getActiveLead(state);
  const field = createBattleFieldState(terrain, lead, enemy);
  const leadIdx = getActiveLeadIndex(state);
  field.sentInPartyIndices = [leadIdx];

  const typeLabel = getTypeLabel(db, enemy);
  const events = buildIntroEvents(db, lead, enemy, terrain);
  events.push(...applySwitchInEffects(db, field, 'enemy', enemy, lead));
  events.push(...applySwitchInEffects(db, field, 'player', lead, enemy));

  state.battle = {
    enemy,
    turn: 1,
    mode: 'root',
    message: `A wild ${enemy.name} (${typeLabel}) appeared!`,
    isTrainer: false,
    field,
  };
  return { enemy, typeLabel, events };
}

/** Start an authentic multi-mon Trainer Battle from pokefirered trainers.h. */
export function beginTrainerBattle(
  state: GameState,
  db: FireRedDatabase,
  rng: Rng,
  trainerSlug: string,
  terrain = 'building'
): BattleStartInfo | null {
  if (state.battle) return null;
  const built = buildTrainerParty(db, trainerSlug, rng);
  if (!built || built.party.length === 0) return null;

  for (const m of state.party) {
    m.statStages = defaultStatStages();
  }
  const lead = getActiveLead(state);
  const enemy = built.party[0];
  const field = createBattleFieldState(terrain, lead, enemy);
  field.sentInPartyIndices = [getActiveLeadIndex(state)];

  const typeLabel = getTypeLabel(db, enemy);
  const events = buildIntroEvents(db, lead, enemy, terrain, built.trainer);
  events.push(...applySwitchInEffects(db, field, 'enemy', enemy, lead));
  events.push(...applySwitchInEffects(db, field, 'player', lead, enemy));

  state.battle = {
    enemy,
    turn: 1,
    mode: 'root',
    message: `${built.trainer.class} ${built.trainer.name} challenges you!`,
    isTrainer: true,
    trainerSlug: built.trainer.slug,
    trainerName: built.trainer.name,
    trainerClass: built.trainer.class,
    trainerPic: built.trainer.pic,
    trainerMoneyRate: built.trainer.moneyRate ?? 5,
    enemyParty: built.party,
    enemyActiveIdx: 0,
    trainerItemsRemaining: [...built.trainer.items],
    field,
  };
  return { enemy, typeLabel, events, trainer: built.trainer };
}

export function endBattle(state: GameState): void {
  state.battle = null;
}

/** Legacy sequential helper preserved for existing unit tests. */
export function resolvePlayerMove(state: GameState, db: FireRedDatabase, rng: Rng, moveIdx: number): PlayerMoveOutcome {
  const battle = state.battle;
  if (!battle) return { kind: 'no-pp' };
  const lead = getActiveLead(state);
  const mv = lead.moves[moveIdx];
  if (!mv || mv.pp <= 0) return { kind: 'no-pp' };
  mv.pp -= 1;

  const res = calculateMoveOutcome(db, lead, battle.enemy, mv, rng);
  battle.mode = 'busy';

  if (res.missed) {
    battle.message = `${lead.name} used ${mv.name}, but it missed!`;
    return { kind: 'miss' };
  }
  if (res.statChangeNote) {
    if (res.statusApplied && battle.enemy.status === 'ok') {
      battle.enemy.status = res.statusApplied;
    }
    battle.message = res.statChangeNote;
    return { kind: 'status' };
  }
  if (res.effectiveness === 0) {
    battle.message = `${lead.name} used ${mv.name}! It doesn't affect wild ${battle.enemy.name}...`;
    return { kind: 'immune' };
  }

  battle.enemy.hp = Math.max(0, battle.enemy.hp - res.damage);
  if (res.statusApplied && battle.enemy.status === 'ok' && battle.enemy.hp > 0) {
    battle.enemy.status = res.statusApplied;
  }

  if (battle.enemy.hp === 0) {
    const exp = awardVictoryExp(db, lead, battle.enemy, Boolean(battle.isTrainer));
    battle.message = `${battle.enemy.name} fainted!`;
    return { kind: 'hit', result: res, exp, enemyFainted: true };
  }

  battle.message = damageMessage('', lead.name, mv.name, res.damage, res, res.isCrit ? ' Critical hit!' : '');
  return { kind: 'hit', result: res, enemyFainted: false };
}

/** Legacy sequential helper preserved for existing unit tests. */
export function resolveEnemyCounterTurn(state: GameState, db: FireRedDatabase, rng: Rng): EnemyCounterOutcome {
  const battle = state.battle;
  if (!battle || battle.enemy.hp <= 0) return { kind: 'no-battle' };
  const enemy = battle.enemy;
  const playerMon = getActiveLead(state);

  battle.turn += 1;
  const move = enemy.moves[randomInt(rng, enemy.moves.length)];
  const res = calculateMoveOutcome(db, enemy, playerMon, move, rng);

  if (res.missed) {
    battle.message = `Wild ${enemy.name} used ${move.name}, but it missed!`;
    battle.mode = 'root';
    return { kind: 'continued', moveName: move.name, result: res };
  }
  if (res.statChangeNote) {
    if (res.statusApplied && playerMon.status === 'ok') playerMon.status = res.statusApplied;
    battle.message = `Wild ${res.statChangeNote}`;
    battle.mode = 'root';
    return { kind: 'continued', moveName: move.name, result: res };
  }
  if (res.effectiveness === 0) {
    battle.message = `Wild ${enemy.name} used ${move.name}! It doesn't affect ${playerMon.name}...`;
    battle.mode = 'root';
    return { kind: 'continued', moveName: move.name, result: res };
  }

  playerMon.hp = Math.max(0, playerMon.hp - res.damage);
  if (res.statusApplied && playerMon.status === 'ok' && playerMon.hp > 0) {
    playerMon.status = res.statusApplied;
  }
  if (playerMon.hp === 0) {
    playerMon.status = 'fnt';
    battle.message = `Wild ${enemy.name} used ${move.name}! ${playerMon.name} fainted!`;
    const hasAlive = state.party.some((m) => m.hp > 0);
    if (!hasAlive) return { kind: 'all-fainted' };
    return { kind: 'forced-switch' };
  }

  battle.message = damageMessage('Wild ', enemy.name, move.name, res.damage, res, res.isCrit ? ' A critical hit!' : '');
  battle.mode = 'root';
  return { kind: 'continued', moveName: move.name, result: res };
}

/** Move a party member into the lead slot; returns true when the switch succeeded. */
export function switchBattleLead(state: GameState, idx: number, forced: boolean): boolean {
  const picked = state.party[idx];
  const battle = state.battle;
  if (!picked || !battle || picked.hp <= 0 || idx === 0) return false;
  state.party.splice(idx, 1);
  state.party.unshift(picked);
  picked.statStages = defaultStatStages();
  battle.message = `Go! ${picked.name}!`;
  battle.mode = forced ? 'root' : 'busy';
  return true;
}

export function useBattleItem(
  state: GameState,
  db: FireRedDatabase,
  itemSlug: string,
  idx: number,
  opts?: { moveIdx?: number; inBattle?: boolean }
): ItemEffectResult {
  const picked = state.party[idx];
  const count = state.bag.items[itemSlug] ?? 0;
  if (!picked || count <= 0) return { used: false, message: 'Out of that item!' };
  const result = applyItemToMon(db, picked, itemSlug, {
    moveIdx: opts?.moveIdx,
    party: state.party,
    inBattle: opts?.inBattle ?? Boolean(state.battle),
  });
  if (!result.used) return result;
  state.bag.items[itemSlug] = count - 1;
  if (state.battle) {
    state.battle.message = result.message;
    state.battle.mode = 'busy';
  }
  return result;
}

export function throwBallInBattle(
  state: GameState,
  db: FireRedDatabase,
  rng: Rng,
  ballSlug: string
): BallOutcome {
  const battle = state.battle;
  if (!battle || (state.bag.capsules[ballSlug] ?? 0) <= 0) return { kind: 'no-balls' };
  const enemy = battle.enemy;
  const alreadyOwned =
    (state.pokedexCaught?.includes(enemy.species) ?? false) ||
    state.party.some((m) => m.species === enemy.species);
  state.bag.capsules[ballSlug] -= 1;

  const attempt = calculateCatchAttempt(db, enemy, ballSlug, { turnCount: battle.turn, alreadyOwned }, rng);
  if (attempt.caught) {
    state.creaturesCaught += 1;
    if (state.pokedexCaught && !state.pokedexCaught.includes(enemy.species)) {
      state.pokedexCaught.push(enemy.species);
    }
    const caughtCopy: MonInstance = { ...enemy, caughtBall: ballSlug, statStages: defaultStatStages() };
    if (state.party.length < 6) {
      state.party.push(caughtCopy);
    } else {
      state.pcBox = state.pcBox ?? [];
      state.pcBox.push(caughtCopy);
    }
    battle.message = `You tossed a ${ballSlug.replace('_', ' ')}!`;
    battle.mode = 'busy';
    return { kind: 'caught', ballSlug, caughtName: enemy.name, attempt };
  }

  const message = shakeMessage(attempt);
  battle.message = message;
  battle.mode = 'busy';
  return { kind: 'broke-free', attempt, message };
}

function awardPartyExpOnEnemyFaint(
  state: GameState,
  db: FireRedDatabase,
  defeated: MonInstance,
  isTrainer: boolean,
  events: BattleVisualEvent[]
): void {
  const battle = state.battle;
  const field = battle?.field;
  const activeIdx = getActiveLeadIndex(state);
  const sentIndices = new Set(field?.sentInPartyIndices ?? [activeIdx]);
  const participantAlive = [...sentIndices].filter((i) => (state.party[i]?.hp ?? 0) > 0);
  const expShareHolders = state.party
    .map((m, idx) => ({ m, idx }))
    .filter(({ m }) => m.hp > 0 && m.heldItem === 'exp_share')
    .map(({ idx }) => idx);

  const levelCap = getLevelCap(state.badges, EVENT_CONFIG.levelCaps);
  const xpMultiplier = EVENT_CONFIG.xpMultiplier;
  const benchXpShare = EVENT_CONFIG.benchXpShare;
  const recipients = new Set<number>([...participantAlive, ...expShareHolders]);
  let bestParticipantExp = 0;

  for (const idx of recipients) {
    const mon = state.party[idx];
    if (!mon || mon.hp <= 0) continue;
    const isExpShareHolder = !participantAlive.includes(idx) && expShareHolders.includes(idx);
    const res = awardVictoryExp(db, mon, defeated, isTrainer, {
      participantsCount: Math.max(1, participantAlive.length),
      expShareCount: expShareHolders.length,
      isExpShareHolder,
      levelCap,
      xpMultiplier,
    });
    if (!isExpShareHolder && res.expGain > bestParticipantExp) {
      bestParticipantExp = res.expGain;
    }
    if (idx === activeIdx) {
      events.push({ type: 'message', text: `${mon.name} gained ${res.expGain} EXP. Points!` });
      for (const seg of res.segments ?? []) {
        events.push({
          type: 'expFill',
          fromPct: seg.fromPct,
          toPct: seg.toPct,
          leveledTo: seg.leveledTo,
          learnedMoves: seg.learnedMoves,
          evolvedFrom: seg.leveledTo && res.evolvedFrom ? res.evolvedFrom : null,
          evolvedTo: seg.leveledTo && res.evolvedFrom ? mon.name : null,
          newMaxHp: mon.maxHp,
          newHp: mon.hp,
        });
        if (seg.leveledTo) {
          events.push({ type: 'message', text: `${mon.name} grew to Lv. ${seg.leveledTo}!` });
        }
        for (const mvName of seg.learnedMoves) {
          events.push({ type: 'message', text: `${mon.name} learned ${mvName}!` });
        }
      }
      if (res.evolvedFrom) {
        events.push({ type: 'message', text: `What? ${res.evolvedFrom} evolved into ${mon.name}!` });
      }
    }
  }

  if (bestParticipantExp > 0 && benchXpShare > 0) {
    const benchExp = Math.floor(bestParticipantExp * benchXpShare);
    if (benchExp > 0) {
      for (let idx = 0; idx < state.party.length; idx++) {
        if (recipients.has(idx)) continue;
        const mon = state.party[idx];
        if (!mon || mon.hp <= 0 || mon.status === 'fnt') continue;
        const bRes = applyExpGainToMon(db, mon, benchExp, { levelCap });
        if (bRes.expGain > 0) {
          events.push({ type: 'message', text: `${mon.name} gained ${bRes.expGain} bench EXP.` });
        }
        if (bRes.evolvedFrom) {
          events.push({ type: 'message', text: `What? ${bRes.evolvedFrom} evolved into ${mon.name}!` });
        }
      }
    }
  }
}

function resolveEnemyFaint(
  state: GameState,
  db: FireRedDatabase,
  events: BattleVisualEvent[]
): TurnResolutionResult | null {
  const battle = state.battle!;
  const field = battle.field!;
  events.push({ type: 'message', text: `${battle.enemy.name} fainted!` });
  awardPartyExpOnEnemyFaint(state, db, battle.enemy, Boolean(battle.isTrainer), events);

  if (battle.isTrainer && battle.enemyParty) {
    const lead = getActiveLead(state);
    const nextIdx = pickBestSwitchIn(db, battle.enemyParty, battle.enemyActiveIdx ?? 0, lead);
    if (nextIdx >= 0) {
      battle.enemyActiveIdx = nextIdx;
      const nextMon = battle.enemyParty[nextIdx];
      battle.enemy = nextMon;
      events.push({
        type: 'switchIn',
        side: 'enemy',
        species: nextMon.species,
        name: nextMon.name,
        level: nextMon.level,
        isShiny: nextMon.isShiny,
        hp: nextMon.hp,
        maxHp: nextMon.maxHp,
        status: nextMon.status,
        isTrainerSendOut: true,
      });
      events.push({ type: 'cry', side: 'enemy', species: nextMon.species, mode: 'normal' });
      events.push({ type: 'message', text: `${battle.trainerClass} ${battle.trainerName} sent out ${nextMon.name}!` });
      events.push(...applySwitchInEffects(db, field, 'enemy', nextMon, lead));
      field.sentInPartyIndices = [getActiveLeadIndex(state)];
      return null;
    }
  }

  // Victory!
  let prizeMoney = field.payDayCoins ?? 0;
  if (battle.isTrainer) {
    const maxEnemyLvl = (battle.enemyParty ?? [battle.enemy]).reduce((m, mon) => Math.max(m, mon.level), 1);
    prizeMoney += maxEnemyLvl * 4 * (battle.trainerMoneyRate ?? 5);
    if (battle.trainerSlug) {
      state.defeatedTrainers = state.defeatedTrainers ?? [];
      if (!state.defeatedTrainers.includes(battle.trainerSlug)) {
        state.defeatedTrainers.push(battle.trainerSlug);
      }
    }
    events.push({ type: 'message', text: `Player defeated ${battle.trainerClass} ${battle.trainerName}!` });
  }
  if (prizeMoney > 0) {
    state.money = (state.money ?? 0) + prizeMoney;
    events.push({ type: 'message', text: `Picked up / won $${prizeMoney}!` });
  }

  const finalMsg = events.filter((e) => e.type === 'message').slice(-1)[0];
  return {
    status: 'victory',
    events,
    message: finalMsg?.type === 'message' ? finalMsg.text : `${battle.enemy.name} fainted!`,
    prizeMoney,
  };
}

function checkPlayerFaintOutcome(
  state: GameState,
  events: BattleVisualEvent[]
): TurnResolutionResult | null {
  const lead = getActiveLead(state);
  if (lead.hp > 0) return null;
  const hasAlive = state.party.some((m) => m.hp > 0);
  if (hasAlive) {
    state.battle!.mode = 'busy';
    return {
      status: 'forced-switch',
      events,
      message: `${lead.name} fainted! Choose your next POKéMON.`,
    };
  }
  const earnedBadges = state.badges.filter((b) => b.earned).length;
  const loss = computeWhiteoutMoneyLoss(state.party, earnedBadges, state.money ?? 0);
  state.money = Math.max(0, (state.money ?? 0) - loss);
  events.push({ type: 'message', text: 'Player is out of usable POKéMON! Player whited out!' });
  return {
    status: 'whiteout',
    events,
    message: loss > 0 ? `Whited out! Lost $${loss} rushing to the PokéCenter.` : 'Whited out! Rushed back to the PokéCenter!',
    whiteoutLoss: loss,
  };
}

/**
 * Full authentic Gen-3 simultaneous battle turn resolution (SetActionsAndBattlersTurnOrder ->
 * Pursuit -> Focus Punch setup -> Priority/Speed/Quick Claw sorted execution -> End-of-Turn effects).
 */
export function executeBattleTurn(
  state: GameState,
  db: FireRedDatabase,
  rng: Rng,
  action: PlayerBattleAction
): TurnResolutionResult {
  const battle = state.battle;
  if (!battle) {
    return { status: 'rejected', events: [], message: 'No active battle.' };
  }
  if (!battle.field) {
    battle.field = createBattleFieldState('grass', getActiveLead(state), battle.enemy);
  }

  const field = battle.field;
  const events: BattleVisualEvent[] = [];
  let lead = getActiveLead(state);
  let enemy = battle.enemy;

  // Validate player action before advancing turn
  let playerMove: MonMoveSlot | null = null;
  if (action.kind === 'move') {
    if (action.moveIdx === -1) {
      playerMove = getStruggleMove(db);
    } else {
      const mv = lead.moves[action.moveIdx];
      if (!mv || mv.pp <= 0) {
        return { status: 'rejected', events: [], message: 'No PP left for this move!' };
      }
      if (field.player.disabledMoveId === mv.moveId && field.player.disabledTurns > 0) {
        return { status: 'rejected', events: [], message: `${mv.name} is disabled!` };
      }
      if (field.player.tauntTurns > 0 && mv.power === 0) {
        return { status: 'rejected', events: [], message: `${lead.name} can't use ${mv.name} while taunted!` };
      }
      if (field.player.torment && field.player.lastMoveId === mv.moveId) {
        return { status: 'rejected', events: [], message: `${lead.name} can't use the same move twice under TORMENT!` };
      }
      if (lead.heldItem === 'choice_band' && field.player.choicedMoveId !== null && field.player.choicedMoveId !== mv.moveId) {
        return { status: 'rejected', events: [], message: 'CHOICE BAND allows only one move!' };
      }
      playerMove = mv;
    }
  } else if (action.kind === 'switch') {
    const picked = state.party[action.partyIdx];
    if (!picked || picked.hp <= 0 || action.partyIdx === 0) {
      return { status: 'rejected', events: [], message: "Can't switch to that POKéMON!" };
    }
    const enemyAb = getEffectiveAbility(enemy, field.enemy);
    const grounded = !lead.types.includes(TYPE.FLYING) && enemyAb !== CONST_ABILITY.ABILITY_LEVITATE;
    const trapped =
      field.player.trapped ||
      field.player.boundTurns > 0 ||
      field.player.ingrain ||
      enemyAb === CONST_ABILITY.ABILITY_SHADOW_TAG ||
      (enemyAb === CONST_ABILITY.ABILITY_ARENA_TRAP && grounded) ||
      (enemyAb === CONST_ABILITY.ABILITY_MAGNET_PULL && lead.types.includes(TYPE.STEEL));
    if (trapped && !lead.types.includes(TYPE.GHOST)) {
      return { status: 'rejected', events: [], message: `${lead.name} can't be switched out!` };
    }
  } else if (action.kind === 'ball') {
    if (battle.isTrainer) {
      return { status: 'rejected', events: [], message: "The TRAINER blocked the BALL! Don't be a thief!" };
    }
    if ((state.bag.capsules[action.ballSlug] ?? 0) <= 0) {
      return { status: 'rejected', events: [], message: 'Out of those Balls!' };
    }
  } else if (action.kind === 'item') {
    if ((state.bag.items[action.itemSlug] ?? 0) <= 0) {
      return { status: 'rejected', events: [], message: 'Out of that item!' };
    }
    if (action.itemSlug === 'poke_doll' && battle.isTrainer) {
      return { status: 'rejected', events: [], message: "Can't use that in a TRAINER battle!" };
    }
  }

  // 1. Run attempt
  if (action.kind === 'run') {
    const esc = tryEscapeBattle(lead, enemy, field, Boolean(battle.isTrainer), rng);
    events.push({ type: 'message', text: esc.reason });
    if (esc.escaped) {
      battle.message = esc.reason;
      return { status: 'escaped', events, message: esc.reason };
    }
    if (battle.isTrainer) {
      battle.message = esc.reason;
      return { status: 'rejected', events, message: esc.reason };
    }
    // Failed escape consumes the player's turn; enemy still moves!
  }

  // 2. Poké Doll instant wild flee
  if (action.kind === 'item' && action.itemSlug === 'poke_doll') {
    state.bag.items.poke_doll -= 1;
    const msg = 'Got away safely using POKé DOLL!';
    events.push({ type: 'message', text: msg });
    battle.message = msg;
    return { status: 'escaped', events, message: msg };
  }

  // 3. Poké Ball throw
  if (action.kind === 'ball') {
    const ballOutcome = throwBallInBattle(state, db, rng, action.ballSlug);
    if (ballOutcome.kind === 'no-balls') {
      return { status: 'rejected', events: [], message: 'Out of those Balls!' };
    }
    const caught = ballOutcome.kind === 'caught';
    events.push({
      type: 'ballThrow',
      ballSlug: action.ballSlug,
      shakes: ballOutcome.attempt.shakes,
      caught,
      species: enemy.species,
      name: enemy.name,
    });
    if (caught) {
      const toBox = state.party.length >= 6 && (state.pcBox?.length ?? 0) > 0;
      const msg = toBox
        ? `Gotcha! ${enemy.name} was caught and sent to PC BOX!`
        : `Gotcha! ${enemy.name} was caught!`;
      events.push({ type: 'message', text: msg });
      battle.message = msg;
      return { status: 'caught', events, message: msg, caughtToBox: toBox };
    }
    events.push({ type: 'message', text: ballOutcome.message });
  }

  // Choose enemy action for this turn
  const enemyAction: EnemyBattleAction =
    battle.isTrainer && battle.trainerSlug && battle.enemyParty
      ? chooseTrainerBattleAction(
          db,
          db.trainers![battle.trainerSlug],
          battle.trainerItemsRemaining ?? [],
          battle.enemyParty,
          battle.enemyActiveIdx ?? 0,
          lead,
          field,
          battle.turn,
          rng
        )
      : chooseWildMove(db, enemy, field, rng);

  let enemyAlreadyActed = false;

  // 4. Player Switch (with Pursuit check!)
  if (action.kind === 'switch') {
    if (enemyAction.kind === 'move' && enemyAction.move.slug === 'pursuit' && enemy.status !== 'slp' && enemy.status !== 'frz') {
      events.push({ type: 'message', text: `${lead.name} is trying to switch out!` });
      const canAct = resolvePreMove(db, enemy, field.enemy, 'enemy', enemyAction.move, field, rng, events);
      if (canAct) {
        const pursuitRes = executeAuthenticMove(db, enemy, 'enemy', lead, field, enemyAction.move, rng, {
          pursuitDoubled: true,
        });
        events.push(...pursuitRes.events);
      }
      enemyAlreadyActed = true;
      const faintRes = checkPlayerFaintOutcome(state, events);
      if (faintRes) return faintRes;
    }

    handleSwitchOut(lead, field, 'player', false);
    events.push({ type: 'switchOut', side: 'player', species: lead.species, name: lead.name });
    const picked = state.party[action.partyIdx];
    state.party.splice(action.partyIdx, 1);
    state.party.unshift(picked);
    lead = picked;
    events.push({
      type: 'switchIn',
      side: 'player',
      species: lead.species,
      name: lead.name,
      level: lead.level,
      isShiny: lead.isShiny,
      hp: lead.hp,
      maxHp: lead.maxHp,
      status: lead.status,
      isTrainerSendOut: false,
    });
    events.push({ type: 'cry', side: 'player', species: lead.species, mode: lead.hp <= lead.maxHp / 2 ? 'weak' : 'normal' });
    events.push({ type: 'message', text: `Go! ${lead.name}!` });
    events.push(...applySwitchInEffects(db, field, 'player', lead, enemy));
  }

  // 5. Player Item (medicine / X-item)
  if (action.kind === 'item') {
    const targetMon = state.party[action.partyIdx] ?? lead;
    const prevHp = targetMon.hp;
    const res = useBattleItem(state, db, action.itemSlug, action.partyIdx, {
      moveIdx: action.moveIdx,
      inBattle: true,
    });
    if (!res.used) {
      return { status: 'rejected', events: [], message: res.message };
    }
    if (res.cureConfusion && targetMon === lead) field.player.confusedTurns = 0;
    if (res.cureInfatuation && targetMon === lead) field.player.infatuated = false;
    if (targetMon === lead && targetMon.hp > prevHp) {
      events.push({ type: 'heal', side: 'player', fromHp: prevHp, toHp: targetMon.hp, maxHp: targetMon.maxHp });
    }
    events.push({ type: 'message', text: res.message });
    if (res.battleBoost) {
      const boostMap: Record<string, 1 | 2 | 3 | 4 | 6> = {
        atk: 1,
        def: 2,
        spd: 3,
        spatk: 4,
        acc: 6,
      };
      if (res.battleBoost === 'crit') {
        field.player.focusEnergy = true;
        events.push({ type: 'message', text: `${lead.name} is getting pumped!` });
      } else if (res.battleBoost === 'mist') {
        field.playerSide.mistTurns = 5;
        events.push({ type: 'message', text: `${lead.name}'s team became shrouded in mist!` });
      } else {
        const sIdx = boostMap[res.battleBoost];
        applyStatStageChange(db, lead, field.player, 'player', sIdx, 1, true, field.playerSide.mistTurns, events);
      }
    }
  }

  // 6. Enemy Switch / Item before moves
  if (!enemyAlreadyActed && enemyAction.kind === 'switch' && battle.enemyParty) {
    handleSwitchOut(enemy, field, 'enemy', false);
    events.push({ type: 'switchOut', side: 'enemy', species: enemy.species, name: enemy.name });
    battle.enemyActiveIdx = enemyAction.partyIdx;
    enemy = battle.enemyParty[enemyAction.partyIdx];
    battle.enemy = enemy;
    events.push({
      type: 'switchIn',
      side: 'enemy',
      species: enemy.species,
      name: enemy.name,
      level: enemy.level,
      isShiny: enemy.isShiny,
      hp: enemy.hp,
      maxHp: enemy.maxHp,
      status: enemy.status,
      isTrainerSendOut: true,
    });
    events.push({ type: 'cry', side: 'enemy', species: enemy.species, mode: 'normal' });
    events.push({ type: 'message', text: `${battle.trainerClass} ${battle.trainerName} sent out ${enemy.name}!` });
    events.push(...applySwitchInEffects(db, field, 'enemy', enemy, lead));
    enemyAlreadyActed = true;
  } else if (!enemyAlreadyActed && enemyAction.kind === 'item') {
    const idx = battle.trainerItemsRemaining?.indexOf(enemyAction.itemSlug) ?? -1;
    if (idx >= 0) battle.trainerItemsRemaining?.splice(idx, 1);
    const prevHp = enemy.hp;
    const itemRes = applyItemToMon(db, enemy, enemyAction.itemSlug, { inBattle: true });
    if (enemy.hp > prevHp) {
      events.push({ type: 'heal', side: 'enemy', fromHp: prevHp, toHp: enemy.hp, maxHp: enemy.maxHp });
    }
    events.push({ type: 'message', text: `${battle.trainerClass} ${battle.trainerName} used ${db.items[enemyAction.itemSlug]?.name ?? enemyAction.itemSlug}!` });
    if (itemRes.battleBoost === 'mist') field.enemySide.mistTurns = 5;
    enemyAlreadyActed = true;
  }

  // 7. Execute Moves in Gen-3 Priority/Speed Order
  const enemyMove = !enemyAlreadyActed && enemyAction.kind === 'move' ? enemyAction.move : null;
  if (playerMove?.effectName === 'EFFECT_FOCUS_PUNCH' && lead.status !== 'slp') {
    events.push({ type: 'message', text: `${lead.name} is tightening its focus!` });
  }
  if (enemyMove?.effectName === 'EFFECT_FOCUS_PUNCH' && enemy.status !== 'slp') {
    events.push({ type: 'message', text: `${enemy.name} is tightening its focus!` });
  }

  const weatherActive = weatherHasEffect(lead, field.player, enemy, field.enemy);
  const hasSpeedBadge = state.badges.some((b) => b.id === 'spark' && b.earned);
  const playerFirst =
    playerMove && enemyMove
      ? whoGoesFirstAuthentic(
          db,
          { mon: lead, move: playerMove, ability: getEffectiveAbility(lead, field.player), badgeBoost: hasSpeedBadge },
          { mon: enemy, move: enemyMove, ability: getEffectiveAbility(enemy, field.enemy), badgeBoost: false },
          { weather: field.weather, weatherActive },
          rng
        )
      : Boolean(playerMove);

  const runSideMove = (side: 'player' | 'enemy', mv: MonMoveSlot): boolean => {
    const atk = side === 'player' ? lead : enemy;
    const def = side === 'player' ? enemy : lead;
    if (atk.hp <= 0 || def.hp <= 0) return false;

    const canAct = resolvePreMove(db, atk, field[side], side, mv, field, rng, events);
    if (!canAct) return false;

    const res = executeAuthenticMove(db, atk, side, def, field, mv, rng);
    events.push(...res.events);

    if (res.usedBatonPass && atk.hp > 0) {
      if (side === 'player') {
        const nextIdx = state.party.findIndex((m, idx) => idx > 0 && m.hp > 0);
        if (nextIdx > 0) {
          const passed = handleSwitchOut(atk, field, 'player', true);
          const stages = [...atk.statStages] as MonInstance['statStages'];
          events.push({ type: 'switchOut', side: 'player', species: atk.species, name: atk.name });
          const nextMon = state.party[nextIdx];
          state.party.splice(nextIdx, 1);
          state.party.unshift(nextMon);
          lead = nextMon;
          events.push({
            type: 'switchIn',
            side: 'player',
            species: nextMon.species,
            name: nextMon.name,
            level: nextMon.level,
            isShiny: nextMon.isShiny,
            hp: nextMon.hp,
            maxHp: nextMon.maxHp,
            status: nextMon.status,
            isTrainerSendOut: false,
          });
          events.push(...applySwitchInEffects(db, field, 'player', nextMon, enemy, passed));
          nextMon.statStages = stages;
          events.push({ type: 'message', text: `Go! ${nextMon.name}!` });
        }
      } else if (battle.enemyParty) {
        const nextIdx = pickBestSwitchIn(db, battle.enemyParty, battle.enemyActiveIdx ?? 0, lead);
        if (nextIdx >= 0) {
          const passed = handleSwitchOut(atk, field, 'enemy', true);
          const stages = [...atk.statStages] as MonInstance['statStages'];
          events.push({ type: 'switchOut', side: 'enemy', species: atk.species, name: atk.name });
          battle.enemyActiveIdx = nextIdx;
          enemy = battle.enemyParty[nextIdx];
          battle.enemy = enemy;
          events.push({
            type: 'switchIn',
            side: 'enemy',
            species: enemy.species,
            name: enemy.name,
            level: enemy.level,
            isShiny: enemy.isShiny,
            hp: enemy.hp,
            maxHp: enemy.maxHp,
            status: enemy.status,
            isTrainerSendOut: true,
          });
          events.push(...applySwitchInEffects(db, field, 'enemy', enemy, lead, passed));
          enemy.statStages = stages;
          events.push({ type: 'message', text: `${battle.trainerClass} ${battle.trainerName} sent out ${enemy.name}!` });
        }
      }
    }

    if (res.forcedDefenderSwitch && def.hp > 0) {
      if (!battle.isTrainer) {
        if ((field.payDayCoins ?? 0) > 0) {
          state.money = (state.money ?? 0) + field.payDayCoins;
        }
        events.push({ type: 'message', text: `${def.name} was blown away!` });
        battle.message = `${def.name} was blown away!`;
        return true;
      }
      // Trainer battle forced switch (Roar / Whirlwind)
      if (side === 'player' && battle.enemyParty) {
        const aliveOpts = battle.enemyParty
          .map((m, idx) => ({ m, idx }))
          .filter(({ m, idx }) => idx !== (battle.enemyActiveIdx ?? 0) && m.hp > 0);
        if (aliveOpts.length > 0) {
          const picked = aliveOpts[randomInt(rng, aliveOpts.length)];
          handleSwitchOut(enemy, field, 'enemy', false);
          battle.enemyActiveIdx = picked.idx;
          enemy = picked.m;
          battle.enemy = enemy;
          events.push({
            type: 'switchIn',
            side: 'enemy',
            species: enemy.species,
            name: enemy.name,
            level: enemy.level,
            isShiny: enemy.isShiny,
            hp: enemy.hp,
            maxHp: enemy.maxHp,
            status: enemy.status,
            isTrainerSendOut: true,
          });
          events.push(...applySwitchInEffects(db, field, 'enemy', enemy, lead));
          events.push({ type: 'message', text: `${enemy.name} was dragged out!` });
        }
      } else if (side === 'enemy') {
        const aliveOpts = state.party
          .map((m, idx) => ({ m, idx }))
          .filter(({ m, idx }) => idx > 0 && m.hp > 0);
        if (aliveOpts.length > 0) {
          const picked = aliveOpts[randomInt(rng, aliveOpts.length)];
          handleSwitchOut(lead, field, 'player', false);
          state.party.splice(picked.idx, 1);
          state.party.unshift(picked.m);
          lead = picked.m;
          events.push({
            type: 'switchIn',
            side: 'player',
            species: lead.species,
            name: lead.name,
            level: lead.level,
            isShiny: lead.isShiny,
            hp: lead.hp,
            maxHp: lead.maxHp,
            status: lead.status,
            isTrainerSendOut: false,
          });
          events.push(...applySwitchInEffects(db, field, 'player', lead, enemy));
          events.push({ type: 'message', text: `${lead.name} was dragged out!` });
        }
      }
    }
    return false;
  };

  if (playerFirst) {
    if (playerMove) {
      const blownAway = runSideMove('player', playerMove);
      if (blownAway) return { status: 'escaped', events, message: `${enemy.name} was blown away!` };
    }
    if (enemy.hp <= 0) {
      const vic = resolveEnemyFaint(state, db, events);
      if (vic) return vic;
    } else if (lead.hp <= 0) {
      const pf = checkPlayerFaintOutcome(state, events);
      if (pf) return pf;
    } else if (enemyMove) {
      const blownAway = runSideMove('enemy', enemyMove);
      if (blownAway) return { status: 'escaped', events, message: `${lead.name} was blown away!` };
    }
  } else {
    if (enemyMove) {
      const blownAway = runSideMove('enemy', enemyMove);
      if (blownAway) return { status: 'escaped', events, message: `${lead.name} was blown away!` };
    }
    if (lead.hp <= 0) {
      const pf = checkPlayerFaintOutcome(state, events);
      if (pf) return pf;
    } else if (enemy.hp <= 0) {
      const vic = resolveEnemyFaint(state, db, events);
      if (vic) return vic;
    } else if (playerMove) {
      const blownAway = runSideMove('player', playerMove);
      if (blownAway) return { status: 'escaped', events, message: `${enemy.name} was blown away!` };
    }
  }

  // Mid-turn faint check after second move
  if (enemy.hp <= 0) {
    const vic = resolveEnemyFaint(state, db, events);
    if (vic) return vic;
  }
  const midPlayerFaint = checkPlayerFaintOutcome(state, events);
  if (midPlayerFaint) return midPlayerFaint;

  // 8. End-of-turn field & status effects
  events.push(...applyAuthenticEndOfTurnEffects(db, lead, enemy, field, rng));

  if (enemy.hp <= 0) {
    const vic = resolveEnemyFaint(state, db, events);
    if (vic) return vic;
  }
  const eotPlayerFaint = checkPlayerFaintOutcome(state, events);
  if (eotPlayerFaint) return eotPlayerFaint;

  battle.turn += 1;
  battle.mode = 'root';
  const lastMsg = events.filter((e) => e.type === 'message').slice(-1)[0];
  const msg = lastMsg?.type === 'message' ? lastMsg.text : `What will ${lead.name} do?`;
  battle.message = msg;
  return { status: 'continue', events, message: msg };
}

/** Send out player's replacement after a faint (applies Spikes/Intimidate/Trace/Weather). */
export function sendOutPlayerReplacement(
  state: GameState,
  db: FireRedDatabase,
  partyIdx: number
): BattleVisualEvent[] {
  const events: BattleVisualEvent[] = [];
  const battle = state.battle;
  const picked = state.party[partyIdx];
  if (!battle || !picked || picked.hp <= 0 || partyIdx === 0) return events;

  state.party.splice(partyIdx, 1);
  state.party.unshift(picked);
  picked.statStages = defaultStatStages();
  const field = battle.field ?? createBattleFieldState('grass', picked, battle.enemy);
  battle.field = field;
  if (!field.sentInPartyIndices.includes(0)) field.sentInPartyIndices.push(0);

  events.push({
    type: 'switchIn',
    side: 'player',
    species: picked.species,
    name: picked.name,
    level: picked.level,
    isShiny: picked.isShiny,
    hp: picked.hp,
    maxHp: picked.maxHp,
    status: picked.status,
    isTrainerSendOut: false,
  });
  events.push({ type: 'cry', side: 'player', species: picked.species, mode: picked.hp <= picked.maxHp / 2 ? 'weak' : 'normal' });
  events.push({ type: 'message', text: `Go! ${picked.name}!` });
  events.push(...applySwitchInEffects(db, field, 'player', picked, battle.enemy));
  battle.message = `Go! ${picked.name}!`;
  battle.mode = 'root';
  return events;
}
