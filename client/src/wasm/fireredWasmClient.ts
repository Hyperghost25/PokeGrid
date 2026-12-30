/**
 * TypeScript bridge between PokeGrid GameState (pure data) and the authentic
 * compiled pokefirered C + ASM engine in /wasm/firered.wasm.
 *
 * Keeps PokeGrid purely responsible for persistent GameState (party, bag,
 * money, badges, pokedex, pcBox) while all battle logic, scripts, sprites,
 * OBJ_WINDOW masks, alpha/brightness blending, and animations execute natively.
 */
import type { GameState } from '../core/gameState.ts';
import { createMon, toMoveSlot } from '../core/monster.ts';
import { clampMonToLevelCap } from '../core/progression.ts';
import type { FireRedDatabase, MonInstance, SpeciesRecord, StatusCondition } from '../data/fireredTypes.ts';

export const GBA_LCD_WIDTH = 240;
export const GBA_LCD_HEIGHT = 160;

export const HostInputMode = {
  BUSY: 0,
  ACTION: 1,
  MOVE: 2,
  SWITCH: 3,
  BAG: 4,
  OVER: 5,
  ENEMY_WAIT: 6,
} as const;
export type HostInputMode = (typeof HostInputMode)[keyof typeof HostInputMode];

export const BattleOutcome = {
  NONE: 0,
  WON: 1,
  LOST: 2,
  DREW: 3,
  RAN: 4,
  PLAYER_TELEPORTED: 5,
  MON_FLED: 6,
  CAUGHT: 7,
} as const;
export type BattleOutcome = (typeof BattleOutcome)[keyof typeof BattleOutcome];

export const WasmSoundKind = {
  SE: 1,
  CRY: 2,
  FANFARE: 3,
  BGM: 4,
  STOP: 5,
} as const;

export const GBA_KEY = {
  A: 1 << 0,
  B: 1 << 1,
  SELECT: 1 << 2,
  START: 1 << 3,
  RIGHT: 1 << 4,
  LEFT: 1 << 5,
  UP: 1 << 6,
  DOWN: 1 << 7,
} as const;

export const MON_DATA = {
  PERSONALITY: 0,
  OT_ID: 1,
  IS_BAD_EGG: 4,
  SPECIES: 11,
  HELD_ITEM: 12,
  MOVE1: 13,
  MOVE2: 14,
  MOVE3: 15,
  MOVE4: 16,
  PP1: 17,
  PP2: 18,
  PP3: 19,
  PP4: 20,
  PP_BONUSES: 21,
  EXP: 25,
  HP_EV: 26,
  ATK_EV: 27,
  DEF_EV: 28,
  SPEED_EV: 29,
  SPATK_EV: 30,
  SPDEF_EV: 31,
  FRIENDSHIP: 32,
  POKEBALL: 38,
  HP_IV: 39,
  ATK_IV: 40,
  DEF_IV: 41,
  SPEED_IV: 42,
  SPATK_IV: 43,
  SPDEF_IV: 44,
  ABILITY_NUM: 46,
  STATUS: 55,
  LEVEL: 56,
  HP: 57,
  MAX_HP: 58,
  ATK: 59,
  DEF: 60,
  SPEED: 61,
  SPATK: 62,
  SPDEF: 63,
  SPECIES_OR_EGG: 65,
} as const;

const TERRAIN_TO_ID: Record<string, number> = {
  grass: 0,
  long_grass: 1,
  sand: 2,
  underwater: 3,
  water: 4,
  pond: 5,
  rock: 6,
  mountain: 6,
  cave: 7,
  building: 8,
  road: 8,
  plain: 9,
};

const TRAINER_SLUG_TO_ID: Record<string, number> = {
  leader_brock: 414,
  leader_misty: 415,
  leader_lt_surge: 416,
  leader_erika: 417,
  leader_koga: 418,
  leader_blaine: 419,
  leader_sabrina: 420,
  leader_giovanni: 350,
};

const FALLBACK_ITEM_IDS: Record<string, number> = {
  master_ball: 1,
  ultra_ball: 2,
  great_ball: 3,
  poke_ball: 4,
  safari_ball: 5,
  net_ball: 6,
  dive_ball: 7,
  nest_ball: 8,
  repeat_ball: 9,
  timer_ball: 10,
  luxury_ball: 11,
  premier_ball: 12,
  potion: 13,
  antidote: 14,
  burn_heal: 15,
  ice_heal: 16,
  awakening: 17,
  paralyze_heal: 18,
  full_restore: 19,
  max_potion: 20,
  hyper_potion: 21,
  super_potion: 22,
  full_heal: 23,
  revive: 24,
  max_revive: 25,
  fresh_water: 26,
  soda_pop: 27,
  lemonade: 28,
  moomoo_milk: 29,
  ether: 34,
  max_ether: 35,
  elixir: 36,
  max_elixir: 37,
  poke_doll: 63,
  fluffy_tail: 64,
};

export interface WasmSoundEvent {
  kind: number;
  id: number;
  pan: number;
  mode: number;
}

export interface FireRedWasmExports {
  memory: WebAssembly.Memory;
  fr_init: (seed: number) => void;
  fr_reset_party_and_bag: () => void;
  fr_set_player_mon: (
    slot: number,
    species: number,
    level: number,
    exp: number,
    hp: number,
    status1: number,
    ivPacked: number,
    personality: number,
    otId: number,
    m0: number,
    m1: number,
    m2: number,
    m3: number,
    heldItem: number
  ) => void;
  fr_set_player_mon_extra: (
    slot: number,
    ppPacked: number,
    evPacked0: number,
    evPacked1: number,
    ppBonuses: number,
    pokeball: number
  ) => void;
  fr_set_enemy_mon: (
    slot: number,
    species: number,
    level: number,
    hp: number,
    ivPacked: number,
    personality: number,
    m0: number,
    m1: number,
    m2: number,
    m3: number,
    heldItem: number
  ) => void;
  fr_set_bag_item: (itemId: number, qty: number) => void;
  fr_start_wild_battle: (terrainId: number) => void;
  fr_start_trainer_battle: (trainerId: number, terrainId: number) => void;
  fr_start_pvp_battle: (seed: number, terrainId: number) => void;
  fr_submit_enemy_action: (kind: number, idx: number) => void;
  fr_step_frame: (heldKeys: number, newKeys: number) => void;
  fr_step_until_input: (maxFrames: number) => number;
  fr_get_framebuffer_ptr: () => number;
  fr_get_input_state: () => number;
  fr_submit_input: (choiceType: number, p0: number, p1: number) => void;
  fr_get_battle_outcome: () => number;
  fr_poll_sound_event: () => number;
  fr_stop_all_sound: () => void;
  fr_play_bgm: (songId: number) => void;
  fr_stop_bgm: () => void;
  fr_play_se: (songId: number) => void;
  fr_play_fanfare: (songId: number) => void;
  fr_play_cry: (species: number, pan: number, mode: number) => void;
  fr_get_audio_buffer_ptr: () => number;
  fr_render_audio_samples: (sampleRate: number, numFrames: number) => number;
  fr_get_player_mon_stat: (slot: number, fieldId: number) => number;
  fr_get_enemy_mon_stat: (slot: number, fieldId: number) => number;
  fr_get_box_mon_stat: (boxId: number, slot: number, fieldId: number) => number;
  fr_get_bag_qty: (itemId: number) => number;
  fr_get_money: () => number;
  fr_set_money: (val: number) => void;
  fr_get_player_party_count: () => number;
  fr_set_badges: (mask: number) => void;
  fr_set_xp_multiplier: (mult: number) => void;
  fr_set_level_cap: (cap: number) => void;
  fr_set_custom_enemy: (flag: number) => void;
  fr_get_pokedex_caught: (speciesId: number) => number;
  fr_set_pokedex_caught: (speciesId: number) => void;
  fr_is_forced_switch: () => number;
  fr_get_displayed_text_ptr: () => number;
  fr_get_active_mon_species: () => number;
  fr_get_active_move_id: (slot: number) => number;
  fr_get_active_move_pp: (slot: number) => number;
  fr_get_active_move_max_pp: (slot: number) => number;
  fr_get_cursor_state: () => number;
  fr_get_diag: () => number;
}

const FR_CHARMAP: Record<number, string> = {
  0x00: ' ', 0x01: 'À', 0x02: 'Á', 0x03: 'Â', 0x04: 'Ç', 0x05: 'È', 0x06: 'É', 0x07: 'Ê',
  0x08: 'Ë', 0x09: 'Ì', 0x0b: 'Î', 0x0c: 'Ï', 0x0d: 'Ò', 0x0e: 'Ó', 0x0f: 'Ô', 0x10: 'Œ',
  0x11: 'Ù', 0x12: 'Ú', 0x13: 'Û', 0x14: 'Ñ', 0x15: 'ß', 0x16: 'à', 0x17: 'á', 0x19: 'ç',
  0x1a: 'è', 0x1b: 'é', 0x1c: 'ê', 0x1d: 'ë', 0x1e: 'ì', 0x20: 'î', 0x21: 'ï', 0x22: 'ò',
  0x23: 'ó', 0x24: 'ô', 0x25: 'œ', 0x26: 'ù', 0x27: 'ú', 0x28: 'û', 0x29: 'ñ', 0x2a: 'º',
  0x2b: 'ª', 0x2c: 'ᵉʳ', 0x2d: '&', 0x2e: '+', 0x34: 'Lv', 0x35: '=', 0x36: ';',
  0x51: '¿', 0x52: '¡', 0x53: 'PK', 0x54: 'MN', 0x5a: 'Í', 0x5b: '%', 0x5c: '(', 0x5d: ')',
  0x68: 'â', 0x6f: 'í', 0x79: '▲', 0x7a: '▼', 0x7b: '◀', 0x7c: '▶', 0x84: 'ᵉ', 0x85: '<',
  0x86: '>', 0xa0: 'ʳᵉ',
  0xa1: '0', 0xa2: '1', 0xa3: '2', 0xa4: '3', 0xa5: '4', 0xa6: '5', 0xa7: '6', 0xa8: '7',
  0xa9: '8', 0xaa: '9', 0xab: '!', 0xac: '?', 0xad: '.', 0xae: '-', 0xaf: '·', 0xb0: '…',
  0xb1: '“', 0xb2: '”', 0xb3: '‘', 0xb4: '’', 0xb5: '♂', 0xb6: '♀', 0xb7: '¥', 0xb8: ',',
  0xb9: '×', 0xba: '/',
  0xbb: 'A', 0xbc: 'B', 0xbd: 'C', 0xbe: 'D', 0xbf: 'E', 0xc0: 'F', 0xc1: 'G', 0xc2: 'H',
  0xc3: 'I', 0xc4: 'J', 0xc5: 'K', 0xc6: 'L', 0xc7: 'M', 0xc8: 'N', 0xc9: 'O', 0xca: 'P',
  0xcb: 'Q', 0xcc: 'R', 0xcd: 'S', 0xce: 'T', 0xcf: 'U', 0xd0: 'V', 0xd1: 'W', 0xd2: 'X',
  0xd3: 'Y', 0xd4: 'Z',
  0xd5: 'a', 0xd6: 'b', 0xd7: 'c', 0xd8: 'd', 0xd9: 'e', 0xda: 'f', 0xdb: 'g', 0xdc: 'h',
  0xdd: 'i', 0xde: 'j', 0xdf: 'k', 0xe0: 'l', 0xe1: 'm', 0xe2: 'n', 0xe3: 'o', 0xe4: 'p',
  0xe5: 'q', 0xe6: 'r', 0xe7: 's', 0xe8: 't', 0xe9: 'u', 0xea: 'v', 0xeb: 'w', 0xec: 'x',
  0xed: 'y', 0xee: 'z', 0xef: '▶', 0xf0: ':', 0xf1: 'Ä', 0xf2: 'Ö', 0xf3: 'Ü', 0xf4: 'ä',
  0xf5: 'ö', 0xf6: 'ü',
};

export function decodeFireRedText(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i]!;
    if (b === 0xff) break; // EOS
    if (b === 0xfe || b === 0xfb || b === 0xfa) {
      out += '\n';
      continue;
    }
    if (b === 0xfc) {
      // Text control sequence (color/font/pause/etc.)
      const cmd = bytes[++i] ?? 0;
      if (cmd === 0x01 || cmd === 0x02 || cmd === 0x03 || cmd === 0x06 || cmd === 0x08 || cmd === 0x0c) {
        i += 1;
      } else if (cmd === 0x04) {
        i += 3;
      }
      continue;
    }
    if (b === 0xfd) {
      i += 1; // placeholder tag
      continue;
    }
    out += FR_CHARMAP[b] ?? '';
  }
  return out.replace(/\n{3,}/g, '\n').trim();
}

export interface ActiveBattleMoveInfo {
  slot: number;
  moveId: number;
  name: string;
  type: number;
  typeName: string;
  power: number;
  pp: number;
  maxPp: number;
}

export function encodeStatus1(status: StatusCondition, sleepTurns = 2): number {
  switch (status) {
    case 'slp':
      return Math.max(1, Math.min(7, sleepTurns));
    case 'psn':
      return 1 << 3;
    case 'brn':
      return 1 << 4;
    case 'frz':
      return 1 << 5;
    case 'par':
      return 1 << 6;
    default:
      return 0;
  }
}

export function decodeStatus1(status1: number, hp: number): { status: StatusCondition; sleepTurns: number } {
  if (hp <= 0) return { status: 'fnt', sleepTurns: 0 };
  if (status1 & 7) return { status: 'slp', sleepTurns: status1 & 7 };
  if (status1 & ((1 << 3) | (1 << 7))) return { status: 'psn', sleepTurns: 0 };
  if (status1 & (1 << 4)) return { status: 'brn', sleepTurns: 0 };
  if (status1 & (1 << 5)) return { status: 'frz', sleepTurns: 0 };
  if (status1 & (1 << 6)) return { status: 'par', sleepTurns: 0 };
  return { status: 'ok', sleepTurns: 0 };
}

export function packIvs(ivs: readonly [number, number, number, number, number, number]): number {
  return (
    ((ivs[0] & 31) << 0) |
    ((ivs[1] & 31) << 5) |
    ((ivs[2] & 31) << 10) |
    ((ivs[3] & 31) << 15) |
    ((ivs[4] & 31) << 20) |
    ((ivs[5] & 31) << 25)
  ) >>> 0;
}

export function resolveItemId(db: FireRedDatabase, slug: string | null | undefined): number {
  if (!slug) return 0;
  const fromDb = db.items[slug]?.id;
  if (fromDb && fromDb > 0) return fromDb;
  return FALLBACK_ITEM_IDS[slug] ?? 0;
}

export function resolveSpeciesId(db: FireRedDatabase, slug: string): number {
  return db.species[slug]?.id ?? 1;
}

export function resolveTrainerId(trainerSlug: string, db?: FireRedDatabase): number | null {
  const fromDb = db?.trainers?.[trainerSlug]?.id;
  if (fromDb && fromDb > 0) return fromDb;
  return TRAINER_SLUG_TO_ID[trainerSlug] ?? null;
}

export function computePersonalityForMon(mon: MonInstance, db: FireRedDatabase, slot = 0): number {
  const sp = db.species[mon.species];
  const abilitySlot = sp && sp.abilities[1] !== 0 && mon.ability === sp.abilities[1] ? 1 : 0;
  const targetNature = ((mon.nature % 25) + 25) % 25;
  const wantShiny = Boolean(mon.isShiny);

  if (wantShiny) {
    for (let hi = 0; hi < 256; hi++) {
      const p = ((hi << 16) | (hi ^ abilitySlot)) >>> 0;
      if (p % 25 === targetNature && (p & 1) === abilitySlot) {
        return p;
      }
    }
  }
  const base = (0x12345600 + slot * 0x01010100) >>> 0;
  for (let low = 0; low < 128; low++) {
    const p = (base + low) >>> 0;
    const shinyVal = ((p >>> 16) ^ (p & 0xffff)) >>> 0;
    if (p % 25 === targetNature && (p & 1) === abilitySlot && (wantShiny ? shinyVal < 8 : shinyVal >= 8)) {
      return p;
    }
  }
  return wantShiny ? 0x00010001 : (0x12345678 ^ (slot * 0x01010101)) >>> 0;
}

export function resolveTerrainId(terrain: string): number {
  return TERRAIN_TO_ID[terrain] ?? 0;
}

export function buildSpeciesIdMap(db: FireRedDatabase): Map<number, SpeciesRecord> {
  const byId = new Map<number, SpeciesRecord>();
  for (const sp of Object.values(db.species)) {
    byId.set(sp.id, sp);
  }
  return byId;
}

export class FireRedWasmEngine {
  public readonly exports: FireRedWasmExports;
  private fbPtr = 0;
  private audioBufferPtr = 0;
  private configuredLevelCap: number | null = null;
  private preBattleBoxKeys = new Map<string, string>();

  private constructor(exports: FireRedWasmExports) {
    this.exports = exports;
    this.exports.fr_init(Math.floor(Math.random() * 0x7fffffff) || 42);
    this.fbPtr = this.exports.fr_get_framebuffer_ptr();
  }

  public static async fromBytes(bytes: BufferSource): Promise<FireRedWasmEngine> {
    const { instance } = await WebAssembly.instantiate(bytes, {});
    return new FireRedWasmEngine(instance.exports as unknown as FireRedWasmExports);
  }

  public static async loadFromUrl(url = '/wasm/firered.wasm'): Promise<FireRedWasmEngine> {
    const resp = await fetch(url);
    if (!resp.ok) {
      throw new Error(`Failed to fetch ${url}: ${resp.status}`);
    }
    const buf = await resp.arrayBuffer();
    return FireRedWasmEngine.fromBytes(buf);
  }

  public reset(seed?: number): void {
    this.exports.fr_init(seed ?? (Math.floor(Math.random() * 0x7fffffff) || 42));
    this.fbPtr = this.exports.fr_get_framebuffer_ptr();
    this.preBattleBoxKeys.clear();
  }

  private snapshotBoxSlots(): void {
    this.preBattleBoxKeys.clear();
    for (let box = 0; box < 14; box++) {
      for (let bslot = 0; bslot < 30; bslot++) {
        const spId = this.exports.fr_get_box_mon_stat(box, bslot, MON_DATA.SPECIES);
        if (!spId || spId === 412) continue;
        const pers = this.exports.fr_get_box_mon_stat(box, bslot, MON_DATA.PERSONALITY) >>> 0;
        const exp = this.exports.fr_get_box_mon_stat(box, bslot, MON_DATA.EXP);
        this.preBattleBoxKeys.set(`${box}:${bslot}`, `${spId}:${pers}:${exp}`);
      }
    }
  }

  public setXpMultiplier(mult: number): void {
    this.exports.fr_set_xp_multiplier(Math.max(1, Math.floor(mult)));
  }

  public setLevelCap(cap: number): void {
    const clamped = Math.max(1, Math.min(100, Math.floor(cap)));
    this.configuredLevelCap = clamped;
    this.exports.fr_set_level_cap(clamped);
  }

  public setCustomEnemy(enabled: boolean): void {
    this.exports.fr_set_custom_enemy(enabled ? 1 : 0);
  }

  public syncStateToWasm(state: GameState, db: FireRedDatabase): void {
    this.exports.fr_reset_party_and_bag();
    this.exports.fr_set_money(0);
    // Spec 06: never grant FireRed badge stat boosts (skews gym balance).
    this.exports.fr_set_badges(0);

    for (const caughtSlug of state.pokedexCaught ?? []) {
      const spId = db.species[caughtSlug]?.id;
      if (spId && spId > 0) this.exports.fr_set_pokedex_caught(spId);
    }

    const party = state.party.slice(0, 6);
    party.forEach((mon, slot) => {
      const speciesId = resolveSpeciesId(db, mon.species);
      const personality = computePersonalityForMon(mon, db, slot);
      const status1 = mon.status === 'fnt' ? 0 : encodeStatus1(mon.status, mon.sleepTurns);
      const hp = mon.status === 'fnt' ? 0 : Math.max(0, mon.hp);
      const m0 = mon.moves[0]?.moveId ?? 0;
      const m1 = mon.moves[1]?.moveId ?? 0;
      const m2 = mon.moves[2]?.moveId ?? 0;
      const m3 = mon.moves[3]?.moveId ?? 0;
      const heldId = resolveItemId(db, mon.heldItem);
      this.exports.fr_set_player_mon(
        slot,
        speciesId,
        mon.level,
        mon.exp >>> 0,
        hp >>> 0,
        status1 >>> 0,
        packIvs(mon.ivs),
        personality,
        0, // Matches gSaveBlock2Ptr->playerTrainerId so player mons always obey
        m0,
        m1,
        m2,
        m3,
        heldId
      );
      const pp0 = mon.moves[0]?.pp ?? 0;
      const pp1 = mon.moves[1]?.pp ?? 0;
      const pp2 = mon.moves[2]?.pp ?? 0;
      const pp3 = mon.moves[3]?.pp ?? 0;
      const ppPacked = ((pp0 & 0xff) | ((pp1 & 0xff) << 8) | ((pp2 & 0xff) << 16) | ((pp3 & 0xff) << 24)) >>> 0;
      const ev0 =
        ((mon.evs[0] & 0xff) |
          ((mon.evs[1] & 0xff) << 8) |
          ((mon.evs[2] & 0xff) << 16) |
          ((mon.evs[3] & 0xff) << 24)) >>>
        0;
      const ev1 = ((mon.evs[4] & 0xff) | ((mon.evs[5] & 0xff) << 8)) >>> 0;
      const ballId = resolveItemId(db, mon.caughtBall ?? 'poke_ball');
      this.exports.fr_set_player_mon_extra(slot, ppPacked, ev0, ev1, 0, ballId);
    });

    for (const [slug, qty] of Object.entries(state.bag.capsules)) {
      const id = resolveItemId(db, slug);
      if (id > 0 && qty > 0) this.exports.fr_set_bag_item(id, qty);
    }
    for (const [slug, qty] of Object.entries(state.bag.items)) {
      const id = resolveItemId(db, slug);
      if (id > 0 && qty > 0) this.exports.fr_set_bag_item(id, qty);
    }

    this.snapshotBoxSlots();
  }

  public setEnemyMon(
    slot: number,
    speciesId: number,
    level: number,
    moves: readonly number[] = [],
    hp = 0xffffffff,
    personality = 0x87654321
  ): void {
    this.exports.fr_set_enemy_mon(
      slot,
      speciesId,
      level,
      hp >>> 0,
      0x10842108,
      personality >>> 0,
      moves[0] ?? 0,
      moves[1] ?? 0,
      moves[2] ?? 0,
      moves[3] ?? 0,
      0
    );
  }

  public startWildBattle(terrain = 'grass'): void {
    this.exports.fr_start_wild_battle(resolveTerrainId(terrain));
  }

  public startPvpBattle(seed: number, terrain = 'building'): void {
    this.exports.fr_start_pvp_battle(seed >>> 0, resolveTerrainId(terrain));
  }

  public submitEnemyAction(kind: 0 | 1 | 2, idx: number): void {
    this.exports.fr_submit_enemy_action(kind, idx);
  }

  public syncPeerPartyToWasm(peerParty: readonly MonInstance[], db: FireRedDatabase): void {
    const count = Math.min(6, peerParty.length);
    for (let slot = 0; slot < count; slot++) {
      const m = peerParty[slot];
      const spId = resolveSpeciesId(db, m.species);
      const moves = m.moves.map((mv) => mv.moveId);
      const personality = computePersonalityForMon(m, db);
      this.setEnemyMon(slot, spId, m.level, moves, m.maxHp, personality);
    }
  }

  public startTrainerBattle(trainerId: number, terrain = 'building'): void {
    this.exports.fr_start_trainer_battle(trainerId, resolveTerrainId(terrain));
  }

  public stepFrame(heldKeys = 0, newKeys = 0): void {
    this.exports.fr_step_frame(heldKeys, newKeys);
  }

  public stepUntilInput(maxFrames = 600): HostInputMode {
    return this.exports.fr_step_until_input(maxFrames) as HostInputMode;
  }

  public isForcedSwitch(): boolean {
    return this.exports.fr_is_forced_switch() !== 0;
  }

  public getInputState(): HostInputMode {
    return this.exports.fr_get_input_state() as HostInputMode;
  }

  public submitInput(choiceType: HostInputMode, p0: number, p1 = 0): void {
    this.exports.fr_submit_input(choiceType, p0, p1);
  }

  public getBattleOutcome(): BattleOutcome {
    return this.exports.fr_get_battle_outcome() as BattleOutcome;
  }

  public getFrameRgba(): Uint8ClampedArray {
    return new Uint8ClampedArray(this.exports.memory.buffer, this.fbPtr, GBA_LCD_WIDTH * GBA_LCD_HEIGHT * 4);
  }

  public stopAllSound(): void {
    this.exports.fr_stop_all_sound();
  }

  public playBgm(songId: number): void {
    this.exports.fr_play_bgm(songId);
  }

  public stopBgm(): void {
    this.exports.fr_stop_bgm();
  }

  public playSe(seId: number): void {
    this.exports.fr_play_se(seId);
  }

  public playFanfare(songId: number): void {
    this.exports.fr_play_fanfare(songId);
  }

  public playCry(speciesId: number, pan = 0, mode = 0): void {
    this.exports.fr_play_cry(speciesId, pan, mode);
  }

  /** Renders PCM straight from the decomp m4a mixer (SE/BGM/cries, stereo interleaved). */
  public renderAudio(sampleRate: number, numFrames: number): Float32Array {
    if (!this.audioBufferPtr) {
      this.audioBufferPtr = this.exports.fr_get_audio_buffer_ptr();
    }
    const frames = this.exports.fr_render_audio_samples(sampleRate, numFrames);
    return new Float32Array(this.exports.memory.buffer, this.audioBufferPtr, frames * 2);
  }

  public pollSoundEvents(): WasmSoundEvent[] {
    const out: WasmSoundEvent[] = [];
    for (;;) {
      const packed = this.exports.fr_poll_sound_event();
      if (packed === 0) break;
      const panRaw = (packed >>> 16) & 0xff;
      out.push({
        kind: packed & 0xf,
        id: (packed >>> 4) & 0xfff,
        pan: panRaw > 127 ? panRaw - 256 : panRaw,
        mode: (packed >>> 24) & 0xff,
      });
    }
    return out;
  }

  public getPlayerMonStat(slot: number, fieldId: number): number {
    return this.exports.fr_get_player_mon_stat(slot, fieldId);
  }

  public getEnemyMonStat(slot: number, fieldId: number): number {
    return this.exports.fr_get_enemy_mon_stat(slot, fieldId);
  }

  public getDisplayedText(): string {
    const ptr = this.exports.fr_get_displayed_text_ptr();
    if (!ptr) return '';
    const slice = new Uint8Array(this.exports.memory.buffer, ptr, 300);
    return decodeFireRedText(slice);
  }

  public getActiveBattleMoves(db: FireRedDatabase): ActiveBattleMoveInfo[] {
    const out: ActiveBattleMoveInfo[] = [];
    for (let slot = 0; slot < 4; slot++) {
      const moveId = this.exports.fr_get_active_move_id(slot);
      if (!moveId) continue;
      const mv = db.moves[String(moveId)];
      const type = mv?.type ?? 0;
      out.push({
        slot,
        moveId,
        name: mv?.name ?? `MOVE #${moveId}`,
        type,
        typeName: db.types[type] ?? 'NORMAL',
        power: mv?.power ?? 0,
        pp: this.exports.fr_get_active_move_pp(slot),
        maxPp: this.exports.fr_get_active_move_max_pp(slot),
      });
    }
    return out;
  }

  public getCursorState(): { actionCursor: number; moveCursor: number } {
    const packed = this.exports.fr_get_cursor_state();
    return {
      actionCursor: packed & 0xf,
      moveCursor: (packed >>> 4) & 0xf,
    };
  }

  public syncWasmToState(
    state: GameState,
    db: FireRedDatabase,
    outcome: BattleOutcome,
    opts?: { levelCap?: number }
  ): void {
    const byId = buildSpeciesIdMap(db);
    const wasmCount = Math.min(6, this.exports.fr_get_player_party_count());

    for (let slot = 0; slot < wasmCount; slot++) {
      const speciesId = this.getPlayerMonStat(slot, MON_DATA.SPECIES);
      if (!speciesId || speciesId === 412) continue;

      const sp = byId.get(speciesId);
      const level = this.getPlayerMonStat(slot, MON_DATA.LEVEL);
      const exp = this.getPlayerMonStat(slot, MON_DATA.EXP);
      const hp = this.getPlayerMonStat(slot, MON_DATA.HP);
      const maxHp = this.getPlayerMonStat(slot, MON_DATA.MAX_HP);
      const atk = this.getPlayerMonStat(slot, MON_DATA.ATK);
      const def = this.getPlayerMonStat(slot, MON_DATA.DEF);
      const spd = this.getPlayerMonStat(slot, MON_DATA.SPEED);
      const spAtk = this.getPlayerMonStat(slot, MON_DATA.SPATK);
      const spDef = this.getPlayerMonStat(slot, MON_DATA.SPDEF);
      const status1 = this.getPlayerMonStat(slot, MON_DATA.STATUS);
      const decodedStatus = decodeStatus1(status1, hp);

      const moveIds = [
        this.getPlayerMonStat(slot, MON_DATA.MOVE1),
        this.getPlayerMonStat(slot, MON_DATA.MOVE2),
        this.getPlayerMonStat(slot, MON_DATA.MOVE3),
        this.getPlayerMonStat(slot, MON_DATA.MOVE4),
      ];
      const pps = [
        this.getPlayerMonStat(slot, MON_DATA.PP1),
        this.getPlayerMonStat(slot, MON_DATA.PP2),
        this.getPlayerMonStat(slot, MON_DATA.PP3),
        this.getPlayerMonStat(slot, MON_DATA.PP4),
      ];

      const existing = state.party[slot];
      const evs: [number, number, number, number, number, number] = [
        this.getPlayerMonStat(slot, MON_DATA.HP_EV),
        this.getPlayerMonStat(slot, MON_DATA.ATK_EV),
        this.getPlayerMonStat(slot, MON_DATA.DEF_EV),
        this.getPlayerMonStat(slot, MON_DATA.SPEED_EV),
        this.getPlayerMonStat(slot, MON_DATA.SPATK_EV),
        this.getPlayerMonStat(slot, MON_DATA.SPDEF_EV),
      ];
      const ivs: [number, number, number, number, number, number] = [
        this.getPlayerMonStat(slot, MON_DATA.HP_IV),
        this.getPlayerMonStat(slot, MON_DATA.ATK_IV),
        this.getPlayerMonStat(slot, MON_DATA.DEF_IV),
        this.getPlayerMonStat(slot, MON_DATA.SPEED_IV),
        this.getPlayerMonStat(slot, MON_DATA.SPATK_IV),
        this.getPlayerMonStat(slot, MON_DATA.SPDEF_IV),
      ];
      const personality = this.getPlayerMonStat(slot, MON_DATA.PERSONALITY) >>> 0;
      const otId = this.getPlayerMonStat(slot, MON_DATA.OT_ID) >>> 0;
      const shinyVal = ((otId >>> 16) ^ (otId & 0xffff) ^ (personality >>> 16) ^ (personality & 0xffff)) >>> 0;

      if (existing) {
        if (sp) existing.species = sp.slug;
        existing.level = level;
        existing.exp = exp;
        existing.hp = hp;
        existing.maxHp = maxHp;
        existing.atk = atk;
        existing.def = def;
        existing.spd = spd;
        existing.spAtk = spAtk;
        existing.spDef = spDef;
        existing.evs = evs;
        existing.status = decodedStatus.status;
        existing.sleepTurns = decodedStatus.sleepTurns;

        const nextMoves = [];
        for (let m = 0; m < 4; m++) {
          const mid = moveIds[m];
          if (!mid) continue;
          const prevSlot = existing.moves[m]?.moveId === mid ? existing.moves[m] : undefined;
          if (prevSlot) {
            prevSlot.pp = pps[m];
            nextMoves.push(prevSlot);
          } else {
            const mv = db.moves[String(mid)];
            if (mv) {
              const created = toMoveSlot(db, mv);
              created.pp = pps[m];
              nextMoves.push(created);
            }
          }
        }
        if (nextMoves.length > 0) existing.moves = nextMoves;
      } else if (sp) {
        const abilityNum = personality & 1;
        const abilityId = sp.abilities[1] !== 0 && abilityNum === 1 ? sp.abilities[1] : sp.abilities[0];
        const caughtMon: MonInstance = createMon(db, sp.slug, level, {
          ivs,
          nature: personality % 25,
          shiny: shinyVal < 8,
          moves: moveIds.filter((id) => id > 0),
        });
        caughtMon.ability = abilityId;
        caughtMon.exp = exp;
        caughtMon.hp = hp;
        caughtMon.maxHp = maxHp;
        caughtMon.atk = atk;
        caughtMon.def = def;
        caughtMon.spd = spd;
        caughtMon.spAtk = spAtk;
        caughtMon.spDef = spDef;
        caughtMon.evs = evs;
        caughtMon.status = decodedStatus.status;
        caughtMon.sleepTurns = decodedStatus.sleepTurns;
        caughtMon.moves.forEach((m, idx) => {
          if (pps[idx] !== undefined) m.pp = pps[idx];
        });
        state.party.push(caughtMon);
        if (outcome === BattleOutcome.CAUGHT) {
          state.creaturesCaught += 1;
          state.pokedexCaught = state.pokedexCaught ?? [];
          if (!state.pokedexCaught.includes(sp.slug)) {
            state.pokedexCaught.push(sp.slug);
          }
        }
      }
    }

    const effectiveCap = opts?.levelCap ?? this.configuredLevelCap;

    // If caught when party was full (6 mons), FireRed stores the new mon in Box 0..13
    if (outcome === BattleOutcome.CAUGHT && wasmCount >= 6) {
      for (let box = 0; box < 14; box++) {
        for (let bslot = 0; bslot < 30; bslot++) {
          const bSpeciesId = this.exports.fr_get_box_mon_stat(box, bslot, MON_DATA.SPECIES);
          if (!bSpeciesId || bSpeciesId === 412) continue;
          const bSp = byId.get(bSpeciesId);
          if (!bSp) continue;
          const bPers = this.exports.fr_get_box_mon_stat(box, bslot, MON_DATA.PERSONALITY) >>> 0;
          const bExp = this.exports.fr_get_box_mon_stat(box, bslot, MON_DATA.EXP);
          const slotKey = `${box}:${bslot}`;
          const slotSig = `${bSpeciesId}:${bPers}:${bExp}`;
          if (this.preBattleBoxKeys.get(slotKey) === slotSig) continue;
          const bOtId = this.exports.fr_get_box_mon_stat(box, bslot, MON_DATA.OT_ID) >>> 0;
          const bShiny = (((bOtId >>> 16) ^ (bOtId & 0xffff) ^ (bPers >>> 16) ^ (bPers & 0xffff)) >>> 0) < 8;
          const bIvs: [number, number, number, number, number, number] = [
            this.exports.fr_get_box_mon_stat(box, bslot, MON_DATA.HP_IV),
            this.exports.fr_get_box_mon_stat(box, bslot, MON_DATA.ATK_IV),
            this.exports.fr_get_box_mon_stat(box, bslot, MON_DATA.DEF_IV),
            this.exports.fr_get_box_mon_stat(box, bslot, MON_DATA.SPEED_IV),
            this.exports.fr_get_box_mon_stat(box, bslot, MON_DATA.SPATK_IV),
            this.exports.fr_get_box_mon_stat(box, bslot, MON_DATA.SPDEF_IV),
          ];
          const bMoves = [
            this.exports.fr_get_box_mon_stat(box, bslot, MON_DATA.MOVE1),
            this.exports.fr_get_box_mon_stat(box, bslot, MON_DATA.MOVE2),
            this.exports.fr_get_box_mon_stat(box, bslot, MON_DATA.MOVE3),
            this.exports.fr_get_box_mon_stat(box, bslot, MON_DATA.MOVE4),
          ].filter((id) => id > 0);
          let bLevel = 1;
          const tbl = db.experienceTables[bSp.growthRate];
          if (tbl) {
            while (bLevel < 100 && tbl[bLevel + 1] <= bExp) bLevel++;
          }
          const boxed = createMon(db, bSp.slug, bLevel, {
            ivs: bIvs,
            nature: bPers % 25,
            shiny: bShiny,
            moves: bMoves,
          });
          boxed.exp = bExp;
          if (effectiveCap !== null) {
            clampMonToLevelCap(db, boxed, effectiveCap);
          }
          state.pcBox = state.pcBox ?? [];
          state.pcBox.push(boxed);
          this.preBattleBoxKeys.set(slotKey, slotSig);
          state.creaturesCaught += 1;
          state.pokedexCaught = state.pokedexCaught ?? [];
          if (!state.pokedexCaught.includes(bSp.slug)) {
            state.pokedexCaught.push(bSp.slug);
          }
        }
      }
    }

    for (const slug of Object.keys(state.bag.capsules)) {
      const id = resolveItemId(db, slug);
      if (id > 0) state.bag.capsules[slug] = this.exports.fr_get_bag_qty(id);
    }
    for (const slug of Object.keys(state.bag.items)) {
      const id = resolveItemId(db, slug);
      if (id > 0) state.bag.items[slug] = this.exports.fr_get_bag_qty(id);
    }

    if (effectiveCap !== null) {
      for (const mon of state.party) {
        clampMonToLevelCap(db, mon, effectiveCap);
      }
    }
  }
}
