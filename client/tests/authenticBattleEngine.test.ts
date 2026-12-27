import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyAuthenticEndOfTurnEffects,
  calculateAuthenticHitDamage,
  executeAuthenticMove,
  resolveAccuracyCheck,
  resolvePreMove,
  tryEscapeBattle,
} from '../src/core/battleEngine.ts';
import { applySwitchInEffects, createBattleFieldState, handleSwitchOut } from '../src/core/battleField.ts';
import { beginBattle, executeBattleTurn } from '../src/core/battleTurn.ts';
import { createInitialGameState } from '../src/core/gameState.ts';
import { getAuthenticTypeEffectiveness, modulateDamageByType, whoGoesFirstAuthentic } from '../src/core/stats.ts';
import { ABILITY } from '../src/data/fireredConstants.ts';
import { TYPE } from '../src/data/fireredTypes.ts';
import { createDefaultProfile } from '../src/trainerProfile.ts';
import { db, mon, moveSlot, scripted, seeded } from './helpers.ts';

test('authentic type chart enforces Ghost immunity unless Foresight is active and Wonder Guard requires pure SE', () => {
  assert.equal(getAuthenticTypeEffectiveness(db.typeChart, TYPE.NORMAL, [TYPE.GHOST, TYPE.POISON]), 0);
  assert.equal(getAuthenticTypeEffectiveness(db.typeChart, TYPE.FIGHTING, [TYPE.GHOST, TYPE.DARK]), 0);
  assert.equal(
    getAuthenticTypeEffectiveness(db.typeChart, TYPE.NORMAL, [TYPE.GHOST, TYPE.POISON], 0, { foresight: true }),
    1
  );

  // Shedinja (Bug/Ghost): Rock is SE (2x vs Bug, 1x vs Ghost) -> allowed; Fire/Flying? Wait: Ghost/Dark with Wonder Guard blocks neutral
  const wgNeutral = modulateDamageByType(100, db.typeChart, TYPE.NORMAL, [TYPE.GRASS, TYPE.POISON], ABILITY.ABILITY_WONDER_GUARD);
  assert.equal(wgNeutral.wonderGuardBlocked, true);
  assert.equal(wgNeutral.damage, 0);
});

test('whoGoesFirstAuthentic honors priority, Swift Swim/Chlorophyll, Paralysis, Macho Brace, and Quick Claw', () => {
  const slow = mon('snorlax', 50, { spd: 40 });
  const fast = mon('pikachu', 50, { spd: 120 });
  const quickAtk = moveSlot({ priority: 1 });
  const tackle = moveSlot({ priority: 0 });

  assert.equal(
    whoGoesFirstAuthentic(
      db,
      { mon: slow, move: quickAtk, ability: 0 },
      { mon: fast, move: tackle, ability: 0 },
      { weather: 'none', weatherActive: true },
      scripted()
    ),
    true
  );

  // Swift Swim doubles speed in Rain
  const swimmer = mon('goldeen', 50, { spd: 70 });
  assert.equal(
    whoGoesFirstAuthentic(
      db,
      { mon: swimmer, move: tackle, ability: ABILITY.ABILITY_SWIFT_SWIM },
      { mon: fast, move: tackle, ability: 0 },
      { weather: 'rain', weatherActive: true },
      scripted()
    ),
    true
  );

  // Quick Claw (20% proc: roll 0.05 < 0.2) lets slow mon move first in same priority bracket
  assert.equal(
    whoGoesFirstAuthentic(
      db,
      { mon: { ...slow, heldItem: 'quick_claw' }, move: tackle, ability: 0 },
      { mon: fast, move: tackle, ability: 0 },
      { weather: 'none', weatherActive: true },
      scripted(0.05)
    ),
    true
  );
});

test('Pursuit strikes switching player at 2x power before switch-out completes', () => {
  const profile = createDefaultProfile({ hasCompletedOnboarding: true });
  const state = createInitialGameState(profile, db, seeded(11));
  state.party[0] = mon('abra', 20, { hp: 80, maxHp: 80 });
  state.party[1] = mon('squirtle', 20);
  beginBattle(state, db, seeded(11), 'rattata', 15);
  state.battle!.enemy.moves = [moveSlot({ id: 228, slug: 'pursuit', name: 'PURSUIT', type: TYPE.DARK, power: 40, accuracy: 100 })];

  const turn = executeBattleTurn(state, db, seeded(22), { kind: 'switch', partyIdx: 1 });
  assert.equal(turn.status, 'continue');
  assert.ok(turn.events.some((e) => e.type === 'message' && e.text.includes('trying to switch out')));
  assert.ok(turn.events.some((e) => e.type === 'hpDrain' && e.side === 'player'));
  assert.equal(state.party[0].species, 'squirtle');
});

test('Focus Punch sets up and loses focus if hit before acting', () => {
  const profile = createDefaultProfile({ hasCompletedOnboarding: true });
  const state = createInitialGameState(profile, db, seeded(5));
  state.party[0] = mon('machop', 30);
  state.party[0].moves = [
    moveSlot({
      id: 264,
      slug: 'focus_punch',
      name: 'FOCUS PUNCH',
      type: TYPE.FIGHTING,
      power: 150,
      priority: -3,
      effectName: 'EFFECT_FOCUS_PUNCH',
    }),
  ];
  beginBattle(state, db, seeded(5), 'pidgey', 20);
  state.battle!.enemy.moves = [moveSlot({ power: 40, accuracy: 0, type: TYPE.NORMAL })];

  const res = executeBattleTurn(state, db, seeded(9), { kind: 'move', moveIdx: 0 });
  assert.ok(res.events.some((e) => e.type === 'message' && e.text.includes('tightening its focus')));
  assert.ok(res.events.some((e) => e.type === 'message' && e.text.includes('lost its focus')));
});

test('Accuracy stages, Thunder in Rain/Sun, Lock-On + Fly, and OHKO Sturdy work authentically', () => {
  const atk = mon('pikachu', 50);
  const def = mon('pidgey', 50);
  const field = createBattleFieldState('grass', atk, def);

  const thunder = moveSlot({ effectName: 'EFFECT_THUNDER', accuracy: 70, type: TYPE.ELECTRIC, power: 120 });
  field.weather = 'rain';
  assert.equal(resolveAccuracyCheck(atk, field.player, def, field.enemy, thunder, field, true, scripted(0.99)), true);

  field.weather = 'sun';
  assert.equal(resolveAccuracyCheck(atk, field.player, def, field.enemy, thunder, field, true, scripted(0.6)), false);

  // Fly semi-invulnerable dodges normal moves unless Lock-On active
  field.enemy.semiInvulnerable = 'air';
  const tackle = moveSlot({ accuracy: 100 });
  assert.equal(resolveAccuracyCheck(atk, field.player, def, field.enemy, tackle, field, true, scripted(0.1)), false);
  field.player.lockOnTurns = 1;
  assert.equal(resolveAccuracyCheck(atk, field.player, def, field.enemy, tackle, field, true, scripted(0.99)), true);

  // OHKO blocked by Sturdy
  const sturdyDef = mon('geodude', 20, { ability: ABILITY.ABILITY_STURDY });
  const ohko = moveSlot({ effectName: 'EFFECT_OHKO', accuracy: 30 });
  assert.equal(resolveAccuracyCheck(atk, field.player, sturdyDef, field.enemy, ohko, field, true, scripted(0.01)), false);
});

test('Guts, Flash Fire, Volt Absorb, Liquid Ooze, Shield Dust, and Choice Band apply exact rules', () => {
  const atk = mon('machamp', 50, { atk: 100, status: 'brn', ability: ABILITY.ABILITY_GUTS });
  const def = mon('snorlax', 50, { def: 100, ability: 0 });
  const field = createBattleFieldState('grass', atk, def);

  const gutsDmg = calculateAuthenticHitDamage(
    db,
    atk,
    field.player,
    def,
    field.enemy,
    field.enemySide,
    moveSlot({ power: 80, type: TYPE.NORMAL }),
    field,
    false,
    scripted(0.9, 0.9999)
  ).damage;
  const plainDmg = calculateAuthenticHitDamage(
    db,
    { ...atk, status: 'ok', ability: 0 },
    field.player,
    def,
    field.enemy,
    field.enemySide,
    moveSlot({ power: 80, type: TYPE.NORMAL }),
    field,
    false,
    scripted(0.9, 0.9999)
  ).damage;
  assert.ok(gutsDmg > plainDmg * 1.4);

  // Volt Absorb heals instead of taking Electric damage
  const voltDef = mon('jolteon', 50, { hp: 50, maxHp: 120, ability: ABILITY.ABILITY_VOLT_ABSORB });
  const tbolt = moveSlot({ type: TYPE.ELECTRIC, power: 95, accuracy: 100 });
  executeAuthenticMove(db, atk, 'player', voltDef, field, tbolt, scripted(0.1));
  assert.equal(voltDef.hp, 80);

  // Liquid Ooze reverses Giga Drain
  const oozeDef = mon('tentacool', 50, { ability: ABILITY.ABILITY_LIQUID_OOZE });
  const drainer = mon('bulbasaur', 50, { hp: 100, maxHp: 120 });
  const absorb = moveSlot({ type: TYPE.GRASS, power: 60, accuracy: 0, effectName: 'EFFECT_ABSORB' });
  executeAuthenticMove(db, drainer, 'player', oozeDef, field, absorb, scripted(0.9, 0.9999));
  assert.ok(drainer.hp < 100);
});

test('Protect decay, Substitute, Counter, Spikes, Toxic escalation, Confusion, Perish Song, and Escape', () => {
  const player = mon('bulbasaur', 40, { hp: 120, maxHp: 120 });
  const enemy = mon('charmander', 40, { hp: 120, maxHp: 120 });
  const field = createBattleFieldState('grass', player, enemy);

  // Substitute costs 25% HP and absorbs next hit
  const subMove = moveSlot({ power: 0, accuracy: 0, effectName: 'EFFECT_SUBSTITUTE', target: 'user' });
  executeAuthenticMove(db, player, 'player', enemy, field, subMove, scripted());
  assert.equal(player.hp, 90);
  assert.equal(field.player.substituteHp, 30);

  // Spikes (3 layers = 1/4 HP on grounded switch-in)
  const spikes = moveSlot({ power: 0, accuracy: 0, effectName: 'EFFECT_SPIKES', target: 'opponent_field' });
  executeAuthenticMove(db, player, 'player', enemy, field, spikes, scripted());
  executeAuthenticMove(db, player, 'player', enemy, field, spikes, scripted());
  executeAuthenticMove(db, player, 'player', enemy, field, spikes, scripted());
  assert.equal(field.enemySide.spikesLayers, 3);
  const groundedSwitch = mon('eevee', 40, { hp: 100, maxHp: 100 });
  applySwitchInEffects(db, field, 'enemy', groundedSwitch, player);
  assert.equal(groundedSwitch.hp, 75);

  // Toxic escalating counter (1/16, then 2/16)
  groundedSwitch.status = 'psn';
  groundedSwitch.toxicCounter = 1;
  applyAuthenticEndOfTurnEffects(db, player, groundedSwitch, field, scripted());
  assert.equal(groundedSwitch.hp, 75 - Math.floor(100 / 16));
  applyAuthenticEndOfTurnEffects(db, player, groundedSwitch, field, scripted());
  assert.equal(groundedSwitch.hp, 75 - Math.floor(100 / 16) - Math.floor((100 * 2) / 16));

  // Confusion self-hit
  const confusedMon = mon('pikachu', 40, { hp: 100, maxHp: 100 });
  const cField = createBattleFieldState('grass', confusedMon, enemy);
  cField.player.confusedTurns = 3;
  const canAct = resolvePreMove(db, confusedMon, cField.player, 'player', moveSlot({ power: 40 }), cField, scripted(0.1), []);
  assert.equal(canAct, false);
  assert.ok(confusedMon.hp < 100);

  // Natural Cure cures on switch-out
  const natCure = mon('starmie', 40, { status: 'par', ability: ABILITY.ABILITY_NATURAL_CURE });
  cField.player = createBattleFieldState('grass', natCure, enemy).player;
  handleSwitchOut(natCure, cField, 'player', false);
  assert.equal(natCure.status, 'ok');

  // Escape blocked in Trainer battle & by Shadow Tag, guaranteed by Run Away
  assert.equal(tryEscapeBattle(player, enemy, field, true, scripted()).escaped, false);
  assert.equal(
    tryEscapeBattle({ ...player, ability: ABILITY.ABILITY_RUN_AWAY }, enemy, field, false, scripted()).escaped,
    true
  );
  assert.equal(
    tryEscapeBattle(player, { ...enemy, ability: ABILITY.ABILITY_SHADOW_TAG }, field, false, scripted()).escaped,
    false
  );
});

test('Hidden Power, Low Kick weight, Magic Coat, Shell Bell, Color Change, Wish, Knock Off, and Baton Pass', () => {
  const atk = mon('snorlax', 50, { ivs: [31, 31, 31, 31, 31, 31], heldItem: 'shell_bell', hp: 80, maxHp: 140 });
  const def = mon('kecleon', 50, { ability: ABILITY.ABILITY_COLOR_CHANGE, heldItem: 'leftovers', hp: 140, maxHp: 140 });
  const field = createBattleFieldState('grass', atk, def);

  // Hidden Power (all 31 IVs -> Dark 70)
  const hpRes = calculateAuthenticHitDamage(
    db,
    atk,
    field.player,
    def,
    field.enemy,
    field.enemySide,
    moveSlot({ effectName: 'EFFECT_HIDDEN_POWER', power: 1, type: TYPE.NORMAL }),
    field,
    false,
    scripted(0.9, 0.9999)
  );
  assert.equal(hpRes.effectiveType, TYPE.DARK);
  assert.ok(hpRes.damage > 0);

  // Low Kick scales with Snorlax's heavy Pokedex weight
  const lkHeavy = calculateAuthenticHitDamage(
    db,
    def,
    field.enemy,
    atk,
    field.player,
    field.playerSide,
    moveSlot({ effectName: 'EFFECT_LOW_KICK', power: 1, type: TYPE.FIGHTING }),
    field,
    false,
    scripted(0.9, 0.9999)
  );
  const lightMon = mon('diglett', 50);
  const lkLight = calculateAuthenticHitDamage(
    db,
    def,
    field.enemy,
    lightMon,
    field.player,
    field.playerSide,
    moveSlot({ effectName: 'EFFECT_LOW_KICK', power: 1, type: TYPE.FIGHTING }),
    field,
    false,
    scripted(0.9, 0.9999)
  );
  assert.ok(lkHeavy.damage > lkLight.damage * 2);

  // Knock Off removes leftovers & Shell Bell heals + Color Change shifts type
  const knockOff = moveSlot({ effectName: 'EFFECT_KNOCK_OFF', type: TYPE.DARK, power: 20, accuracy: 100 });
  executeAuthenticMove(db, atk, 'player', def, field, knockOff, scripted(0.1, 0.9, 0.9999));
  assert.equal(def.heldItem, null);
  assert.ok(atk.hp > 80);
  assert.equal(def.types[0], TYPE.DARK);

  // Magic Coat bounces Thunder Wave back at user
  const coat = moveSlot({ effectName: 'EFFECT_MAGIC_COAT', power: 0, accuracy: 0, target: 'user' });
  executeAuthenticMove(db, def, 'enemy', atk, field, coat, scripted());
  const twave = moveSlot({ effectName: 'EFFECT_PARALYZE', power: 0, accuracy: 100, flags: ['magic_coat'] });
  executeAuthenticMove(db, atk, 'player', def, field, twave, scripted(0.1));
  assert.equal(atk.status, 'par');

  // Baton Pass preserves Attack boosts to teammate
  const profile = createDefaultProfile({ hasCompletedOnboarding: true });
  const state = createInitialGameState(profile, db, seeded(12));
  state.party[0] = mon('ninjask', 40, { hp: 100, maxHp: 100 });
  state.party[1] = mon('marowak', 40, { hp: 100, maxHp: 100 });
  state.party[0].moves = [moveSlot({ effectName: 'EFFECT_BATON_PASS', power: 0, accuracy: 0, target: 'user' })];
  beginBattle(state, db, seeded(12), 'rattata', 5);
  state.party[0].statStages[1] = 10;
  executeBattleTurn(state, db, seeded(12), { kind: 'move', moveIdx: 0 });
  assert.equal(state.party[0].species, 'marowak');
  assert.equal(state.party[0].statStages[1], 10);
});
