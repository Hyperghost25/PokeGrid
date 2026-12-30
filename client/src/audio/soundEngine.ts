import type { FireRedDatabase } from '../data/fireredTypes.ts';
import { FireRedBgm, FireRedCryMode, FireRedSe, FireRedWasmAudio } from './fireredWasmAudio.ts';

export type SoundEffectId =
  | 'ui_cursor'
  | 'ui_confirm'
  | 'ui_cancel'
  | 'ui_heal'
  | 'hit_normal'
  | 'hit_super'
  | 'hit_nve'
  | 'miss'
  | 'faint_drop'
  | 'ball_throw'
  | 'ball_open'
  | 'ball_bounce'
  | 'ball_shake'
  | 'ball_click'
  | 'caught_fanfare'
  | 'exp_tick'
  | 'level_up'
  | 'stat_up'
  | 'stat_down'
  | 'status_brn'
  | 'status_psn'
  | 'status_par'
  | 'status_slp'
  | 'status_frz'
  | 'status_confuse'
  | 'move_slash'
  | 'move_beam'
  | 'move_projectile'
  | 'move_wave'
  | 'move_pillar'
  | 'move_orbit'
  | 'move_impact'
  | 'encounter_alert';

/** Canonical decomp SE IDs (pokefirered/include/constants/songs.h). */
const SE_MAP: Record<SoundEffectId, number> = {
  ui_cursor: FireRedSe.SELECT,
  ui_confirm: FireRedSe.CLICK,
  ui_cancel: FireRedSe.PC_OFF,
  ui_heal: FireRedSe.USE_ITEM,
  hit_normal: FireRedSe.EFFECTIVE,
  hit_super: FireRedSe.SUPER_EFFECTIVE,
  hit_nve: FireRedSe.NOT_EFFECTIVE,
  miss: FireRedSe.FAILURE,
  faint_drop: FireRedSe.FAINT,
  ball_throw: FireRedSe.BALL_THROW,
  ball_open: FireRedSe.BALL_OPEN,
  ball_bounce: FireRedSe.BALL_BOUNCE_1,
  ball_shake: FireRedSe.BALL,
  ball_click: FireRedSe.SUCCESS,
  exp_tick: FireRedSe.EXP,
  stat_up: FireRedSe.SUCCESS,
  stat_down: FireRedSe.FAILURE,
  status_brn: FireRedSe.SE_M_EMBER,
  status_psn: FireRedSe.SE_M_TOXIC,
  status_par: FireRedSe.SE_M_THUNDER_WAVE,
  status_slp: FireRedSe.SE_M_SING,
  status_frz: FireRedSe.SE_M_BLIZZARD,
  status_confuse: FireRedSe.SE_M_CONFUSE_RAY,
  move_slash: FireRedSe.SE_M_CUT,
  move_beam: FireRedSe.SE_M_HYPER_BEAM,
  move_projectile: FireRedSe.SE_M_BUBBLE_BEAM,
  move_wave: FireRedSe.SE_M_WATERFALL,
  move_pillar: FireRedSe.SE_M_EARTHQUAKE,
  move_orbit: FireRedSe.SE_M_PSYBEAM,
  move_impact: FireRedSe.SE_M_HEADBUTT,
  encounter_alert: FireRedSe.DING_DONG,
  caught_fanfare: 0,
  level_up: 0,
};

/**
 * Thin facade over the real FireRed decomp audio engine compiled in firered.wasm.
 * Every SE, cry, fanfare and BGM sample comes from the decomp sound data/mixer;
 * no generated or pre-converted audio files are used.
 * Safe no-op in headless/Node test environments.
 */
export class BattleSoundEngine {
  private ctx: AudioContext | null = null;
  public readonly wasmAudio = new FireRedWasmAudio(this);
  public muted = false;

  public unlock(): void {
    this.ensureContext();
    this.wasmAudio.ensureBgm(FireRedBgm.ROUTE_1);
  }

  /** Shared AudioContext for native WASM PCM streaming. */
  public getContext(): AudioContext | null {
    return this.ensureContext();
  }

  private ensureContext(): AudioContext | null {
    if (this.muted || typeof window === 'undefined') return null;
    const AudioCtx =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    if (!this.ctx) {
      try {
        this.ctx = new AudioCtx();
      } catch {
        return null;
      }
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  public async playCry(
    db: FireRedDatabase,
    speciesSlug: string,
    opts?: { mode?: 'normal' | 'weak' | 'faint'; side?: 'player' | 'enemy'; volume?: number }
  ): Promise<void> {
    const speciesId = db.species[speciesSlug]?.id ?? 0;
    if (!speciesId) return;
    const pan = opts?.side === 'player' ? -40 : opts?.side === 'enemy' ? 40 : 0;
    const mode =
      opts?.mode === 'faint'
        ? FireRedCryMode.FAINT
        : opts?.mode === 'weak'
          ? FireRedCryMode.WEAK
          : FireRedCryMode.NORMAL;
    this.wasmAudio.playCry(speciesId, pan, mode);
  }

  public playSfx(id: SoundEffectId, _opts?: { pan?: number; volume?: number }): void {
    if (id === 'caught_fanfare') {
      this.wasmAudio.playFanfare(FireRedBgm.CAUGHT);
      return;
    }
    if (id === 'level_up') {
      this.wasmAudio.playFanfare(FireRedBgm.LEVEL_UP);
      return;
    }
    this.wasmAudio.playSe(SE_MAP[id]);
  }

  public setLowHpAlert(_active: boolean): void {
    // Native decomp battle engine emits its own low-HP SE/BGM.
  }

  public playEncounterStart(): void {
    // Native battle stage starts decomp battle BGM and Pokémon cries.
  }

  public playBgm(bgmId: number): void {
    this.wasmAudio.playBgm(bgmId);
  }

  public setOverworldSong(bgmId: number): void {
    this.wasmAudio.setOverworldSong(bgmId);
  }

  public stopBgm(): void {
    this.wasmAudio.stopBgm();
  }
}
