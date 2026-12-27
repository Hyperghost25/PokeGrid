import test from 'node:test';
import assert from 'node:assert/strict';
import { parseGameState, serializeGameState } from '../src/core/persistence.ts';
import { createDefaultProfile, loadTrainerProfile, saveTrainerProfile } from '../src/trainerProfile.ts';
import { createMemoryStorage } from '../src/storage/browserStorage.ts';
import { GameStore } from '../src/core/gameStore.ts';
import { db, seeded } from './helpers.ts';

function stateFixture() {
  const profile = createDefaultProfile({ hasCompletedOnboarding: true });
  profile.trainerIdNo = '12345';
  profile.createdAt = 0;
  return new GameStore(profile, db, seeded(1)).state;
}

test('trainer profile round-trips through injected storage and tolerates invalid saves', () => {
  const storage = createMemoryStorage();
  const profile = createDefaultProfile({ hasCompletedOnboarding: true });
  profile.name = 'ASH';
  saveTrainerProfile(profile, storage);
  assert.equal(loadTrainerProfile(storage).name, 'ASH');
  assert.equal(loadTrainerProfile(storage).trainerIdNo, profile.trainerIdNo);

  storage.setItem('pokegrid_trainer_profile_v1', '{not-json');
  assert.equal(loadTrainerProfile(storage).name, 'RED');

  storage.setItem('pokegrid_trainer_profile_v1', JSON.stringify({
    bodyStyle: 'ranger',
    skinColor: '#ff0000',
    gender: 'girl',
  }));
  const migrated = loadTrainerProfile(storage);
  assert.equal(migrated.archetype, 'ranger');
  assert.equal(migrated.gender, 'girl');
});

test('game state serialization round-trips and rejects invalid save data', () => {
  const state = stateFixture();
  state.battle = null;
  const parsed = parseGameState(serializeGameState(state));
  assert.deepEqual(parsed, state);

  assert.equal(parseGameState(null), null);
  assert.equal(parseGameState(''), null);
  assert.equal(parseGameState('<<<'), null);
  assert.equal(parseGameState(JSON.stringify({ version: 99, state })), null);
  assert.equal(parseGameState(JSON.stringify({ version: 1, state: { ...state, party: [] } })), null);
  assert.equal(parseGameState(JSON.stringify({ version: 1, state: { ...state, party: [...state.party, ...state.party, ...state.party, ...state.party] } })), null);
  assert.equal(parseGameState(JSON.stringify({ version: 1, state: { ...state, stepsWalked: -1 } })), null);
  assert.equal(parseGameState(JSON.stringify({ version: 1, state: { ...state, bag: { ...state.bag, capsules: { ...state.bag.capsules, poke_ball: -5 } } } })), null);
  assert.equal(parseGameState(JSON.stringify({ version: 1, state: { ...state, battle: { enemy: state.party[0], mode: 'invalid', message: '', turn: 1 } } })), null);
  assert.equal(parseGameState(JSON.stringify({ version: 1, state: { ...state, party: [{ ...state.party[0], hp: state.party[0].maxHp + 1 }] } })), null);
});
