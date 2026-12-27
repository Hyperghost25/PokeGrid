import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DIR_ANGLE,
  DIR_SHORT,
  doorKey,
  findAdjacentNpc,
  findAdjacentSign,
  findNearestWalkable,
  findWalkablePath,
  screenDirToGridDir,
  SEM_LABELS,
  spawnCampusNpcs,
  TallGrassEncounterCounter,
  tileKey,
} from '../src/core/overworld.ts';
import { SEM_OPEN_GROUND, SEM_ROAD_MAIN, SEM_TALL_GRASS, type WorldData } from '../src/types.ts';

function makeWorld(width: number, height: number, blocked: Array<[number, number]> = []): WorldData {
  const total = width * height;
  const collision = new Array(total).fill(0);
  for (const [r, c] of blocked) collision[r * width + c] = 1;
  return {
    width,
    height,
    gps: { homeLat: 0, homeLon: 0, epsgCode: 32610, originEasting: 0, originNorthing: 0, minEasting: 0, maxNorthing: 0, metersPerTile: 1, rotationDeg: 0 },
    playerStart: [0, 0],
    semanticIds: {},
    grid: new Array(total).fill(SEM_OPEN_GROUND),
    collision,
    buildings: [],
    trees: [],
    fences: [],
    signs: [],
  };
}

test('findWalkablePath returns BFS directions, detours around walls, and rejects bad goals', () => {
  const world = makeWorld(3, 3, [[0, 1], [1, 1]]);
  assert.deepEqual(findWalkablePath(0, 0, 0, 0, world), []);
  assert.deepEqual(findWalkablePath(0, 0, 0, 1, world), []);
  assert.deepEqual(findWalkablePath(0, 0, 9, 9, world), []);
  assert.deepEqual(
    findWalkablePath(0, 0, 0, 2, world),
    ['down', 'down', 'right', 'right', 'up', 'up']
  );
  assert.deepEqual(findWalkablePath(0, 0, 0, 2, world, 3), []);
});

test('findNearestWalkable clamps, finds closest open tile, and falls back to playerStart', () => {
  const world = makeWorld(5, 5, [[0, 0], [0, 1], [1, 0], [1, 1], [2, 0], [2, 1]]);
  assert.deepEqual(findNearestWalkable(-10, 99, world), [0, 4]);
  assert.deepEqual(findNearestWalkable(0, 0, world), [0, 2]);
  assert.deepEqual(findNearestWalkable(2.4, 1.6, world), [2, 2]);
  assert.deepEqual(findNearestWalkable(1.4, 0.5, world), [0, 2]);

  const sealed = makeWorld(2, 2, [[0, 0], [0, 1], [1, 0], [1, 1]]);
  sealed.playerStart = [1, 1];
  assert.deepEqual(findNearestWalkable(0, 0, sealed), [1, 1]);
});

test('interaction keys, sign priority and camera-relative direction mapping', () => {
  assert.equal(tileKey(3, 4), '3,4');
  assert.equal(doorKey(3, 4), '4,4');
  const signs = new Map([
    ['1,2', { row: 1, col: 2, label: 'UP' }],
    ['3,2', { row: 3, col: 2, label: 'DOWN' }],
  ]);
  assert.equal(findAdjacentSign(2, 2, signs)?.label, 'UP');
  assert.equal(findAdjacentSign(2, 2, new Map([['3,2', { row: 3, col: 2, label: 'DOWN' }]]))?.label, 'DOWN');
  assert.equal(findAdjacentSign(2, 2, new Map()), null);

  assert.equal(screenDirToGridDir('up', 0), 'up');
  assert.equal(screenDirToGridDir('right', 0), 'right');
  assert.equal(screenDirToGridDir('up', -Math.PI / 2), 'right');
  assert.equal(screenDirToGridDir('up', Math.PI), 'down');
  assert.deepEqual(DIR_ANGLE, { up: 0, right: 90, down: 180, left: 270 });
  assert.deepEqual(DIR_SHORT, { up: 'N', right: 'E', down: 'S', left: 'W' });
  assert.equal(SEM_LABELS[SEM_TALL_GRASS], 'Tall Grass Park');
  assert.equal(SEM_LABELS[SEM_ROAD_MAIN], 'Arterial Road');
});

test('tall grass encounters trigger on every 5th grass step and persist across non-grass steps', () => {
  const counter = new TallGrassEncounterCounter();
  const triggers: boolean[] = [];
  for (const sem of [SEM_TALL_GRASS, SEM_TALL_GRASS, SEM_OPEN_GROUND, SEM_TALL_GRASS, SEM_TALL_GRASS, SEM_TALL_GRASS]) {
    triggers.push(counter.recordStep(sem));
  }
  assert.deepEqual(triggers, [false, false, false, false, false, true]);
  assert.equal(counter.recordStep(SEM_TALL_GRASS), false);
  counter.reset();
  assert.equal(counter.recordStep(SEM_TALL_GRASS), false);
});

test('spawnCampusNpcs places trainers/healer/guide on free walkable non-door tiles and findAdjacentNpc detects them', () => {
  const world = makeWorld(40, 40, [[18, 22]]);
  world.playerStart = [20, 20];
  world.buildings.push({
    id: 1,
    name: 'PokeCenter',
    kind: 'pokecenter',
    row0: 14,
    col0: 18,
    width: 4,
    height: 3,
    doorRow: 16,
    doorCol: 20,
    hasMailbox: false,
  });
  const npcs = spawnCampusNpcs(world);
  assert.equal(npcs.length, 10);
  const coords = new Set<string>();
  for (const n of npcs) {
    const key = tileKey(n.row, n.col);
    assert.equal(coords.has(key), false, `duplicate NPC tile ${key}`);
    coords.add(key);
    assert.notEqual(key, tileKey(20, 20));
    assert.notEqual(key, tileKey(16, 20));
    assert.notEqual(key, tileKey(17, 20));
    assert.equal(world.collision[n.row * world.width + n.col], 0);
  }
  const trainers = npcs.filter((n) => n.role === 'trainer');
  assert.equal(trainers.length, 8);
  const npcMap = new Map(npcs.map((n) => [tileKey(n.row, n.col), n]));
  const first = npcs[0];
  assert.equal(findAdjacentNpc(first.row + 1, first.col, npcMap)?.id, first.id);
  assert.equal(findAdjacentNpc(0, 0, npcMap), null);
});
