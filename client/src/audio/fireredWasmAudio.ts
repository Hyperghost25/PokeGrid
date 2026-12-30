/**
 * Authentic FireRed audio straight from the compiled decomp WASM engine.
 * Song/SE/cry IDs are the canonical constants from pokefirered/include/constants/songs.h
 * and pokefirered/include/constants/sound.h.
 */
import type { BattleSoundEngine } from './soundEngine.ts';
import { WasmAudioStream } from './wasmAudioStream.ts';
import { FireRedWasmEngine } from '../wasm/fireredWasmClient.ts';

export const FireRedBgm = {
  ROUTE_1: 291,       // MUS_ROUTE1
  ROUTE_3: 293,       // MUS_ROUTE3
  ROUTE_24: 292,      // MUS_ROUTE24
  ROUTE_11: 294,      // MUS_ROUTE11
  PALLET: 300,        // MUS_PALLET
  VIRIDIAN_FOREST: 287,
  MT_MOON: 288,
  POKE_CENTER: 303,   // MUS_POKE_CENTER
  POKE_MANSION: 289,
  CELADON: 309,
  FUCHSIA: 308,
  VERMILLION: 313,
  PEWTER: 314,
  GYM: 275,           // MUS_GYM
  VS_WILD: 298,       // MUS_VS_WILD
  VS_TRAINER: 297,    // MUS_VS_TRAINER
  VS_GYM_LEADER: 296, // MUS_VS_GYM_LEADER
  VS_CHAMPION: 299,
  VICTORY_WILD: 311,
  VICTORY_TRAINER: 310,
  VICTORY_GYM_LEADER: 312,
  LEVEL_UP: 257,      // MUS_LEVEL_UP
  CAUGHT: 322,        // MUS_CAUGHT
  HEAL: 256,          // MUS_HEAL
  OBTAIN_ITEM: 258,
} as const;

export const FireRedSe = {
  USE_ITEM: 1,
  PC_OFF: 3,
  PC_ON: 4,
  SELECT: 5,
  WIN_OPEN: 6,
  NOT_EFFECTIVE: 12,
  EFFECTIVE: 13,
  SUPER_EFFECTIVE: 14,
  BALL_OPEN: 15,
  FAINT: 16,
  FLEE: 17,
  BALL: 23,
  SUCCESS: 25,
  FAILURE: 26,
  EXP: 27,
  SWITCH: 29,
  CLICK: 30,
  SAVE: 48,
  BALL_BOUNCE_1: 49,
  BALL_THROW: 54,
  DING_DONG: 66,
  SE_M_CUT: 121,
  SE_M_THUNDER_WAVE: 131,
  SE_M_TOXIC: 141,
  SE_M_EMBER: 144,
  SE_M_BLIZZARD: 146,
  SE_M_HEADBUTT: 155,
  SE_M_SING: 165,
  SE_M_BUBBLE_BEAM: 175,
  SE_M_PSYBEAM: 182,
  SE_M_CONFUSE_RAY: 189,
  SE_M_HYPER_BEAM: 208,
  SE_M_WATERFALL: 209,
  SE_M_EARTHQUAKE: 227,
} as const;

export const FireRedCryMode = {
  NORMAL: 0,
  FAINT: 5,
  WEAK: 11,
} as const;

export class FireRedWasmAudio {
  private readonly sound: BattleSoundEngine;
  private enginePromise: Promise<FireRedWasmEngine> | null = null;
  private engine: FireRedWasmEngine | null = null;
  private battleEngine: FireRedWasmEngine | null = null;
  private stream: WasmAudioStream | null = null;
  private currentBgm: number | null = null;
  private paused = false;

  constructor(sound: BattleSoundEngine) {
    this.sound = sound;
  }

  public unlock(): void {
    if (this.sound.muted || typeof window === 'undefined') return;
    if (!this.sound.getContext()) return;
    if (!this.enginePromise) {
      this.enginePromise = FireRedWasmEngine.loadFromUrl('/wasm/firered.wasm')
        .then((engine) => {
          engine.reset(0x5eed);
          this.engine = engine;
          this.stream = new WasmAudioStream(engine, this.sound);
          if (!this.paused) this.stream.start();
          if (this.currentBgm !== null) engine.playBgm(this.currentBgm);
          return engine;
        })
        .catch((err) => {
          this.enginePromise = null;
          console.error('[PokeGrid] Failed to load FireRed WASM audio engine', err);
          throw err;
        });
    }
  }

  private getEngine(): FireRedWasmEngine | null {
    if (this.sound.muted) return null;
    if (this.battleEngine) return this.battleEngine;
    this.unlock();
    return this.engine;
  }

  public setBattleEngine(engine: FireRedWasmEngine | null): void {
    this.battleEngine = engine;
  }

  public playBgm(songId: number): void {
    this.currentBgm = songId;
    this.paused = false;
    this.getEngine()?.playBgm(songId);
  }

  /** Start the default overworld BGM once, unless a zone already selected a song. */
  public ensureBgm(defaultSongId: number): void {
    if (this.currentBgm === null) {
      this.playBgm(defaultSongId);
      return;
    }
    this.unlock();
  }

  /** Change overworld BGM without restarting the PCM stream (e.g. on tile zone change). */
  public setOverworldSong(songId: number): void {
    if (this.currentBgm === songId) return;
    this.currentBgm = songId;
    if (!this.paused) this.getEngine()?.playBgm(songId);
  }

  public stopBgm(): void {
    this.currentBgm = null;
    this.engine?.stopBgm();
  }

  public playSe(seId: number): void {
    this.getEngine()?.playSe(seId);
  }

  public playFanfare(songId: number): void {
    this.getEngine()?.playFanfare(songId);
  }

  public playCry(speciesId: number, pan = 0, mode: number = FireRedCryMode.NORMAL): void {
    if (speciesId <= 0) return;
    this.getEngine()?.playCry(speciesId, Math.max(-127, Math.min(127, Math.round(pan))), mode);
  }

  /** Silence overworld music while the battle WASM engine owns audio output. */
  public pauseForBattle(): void {
    this.paused = true;
    this.stream?.stop();
    this.engine?.stopBgm();
  }

  public resumeAfterBattle(): void {
    this.paused = false;
    if (this.sound.muted) return;
    this.stream?.start();
    if (this.currentBgm !== null) this.engine?.playBgm(this.currentBgm);
  }
}
