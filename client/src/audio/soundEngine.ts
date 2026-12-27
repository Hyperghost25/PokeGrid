import type { FireRedDatabase } from '../data/fireredTypes.ts';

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
  | 'move_impact';

/**
 * Web Audio API sound engine for FireRed cries (with pitch/pan modes),
 * synthesized GBA SFX, and low-HP alert loop.
 * Safe no-op in headless/Node test environments.
 */
export class BattleSoundEngine {
  private ctx: AudioContext | null = null;
  private readonly cryCache = new Map<string, AudioBuffer>();
  private activeCrySource: AudioBufferSourceNode | null = null;
  private activeHtmlCry: HTMLAudioElement | null = null;
  private lowHpTimer: number | null = null;
  public muted = false;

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
    if (this.muted) return;
    const cryFile = db.species[speciesSlug]?.cry;
    if (!cryFile) return;

    const mode = opts?.mode ?? 'normal';
    const rate = mode === 'faint' ? 0.94 : mode === 'weak' ? 0.976 : 1.0;
    const pan = opts?.side === 'player' ? -0.4 : opts?.side === 'enemy' ? 0.4 : 0;
    const vol = opts?.volume ?? 0.38;

    const ctx = this.ensureContext();
    if (ctx && typeof fetch === 'function') {
      try {
        let buf = this.cryCache.get(cryFile);
        if (!buf) {
          const res = await fetch(`/assets/audio/cries/${cryFile}`);
          if (res.ok) {
            const arr = await res.arrayBuffer();
            buf = await ctx.decodeAudioData(arr);
            this.cryCache.set(cryFile, buf);
          }
        }
        if (buf) {
          if (this.activeCrySource) {
            try {
              this.activeCrySource.stop();
            } catch {
              // ignore already stopped
            }
          }
          const src = ctx.createBufferSource();
          src.buffer = buf;
          src.playbackRate.value = rate;

          const gain = ctx.createGain();
          gain.gain.value = vol;

          if (typeof ctx.createStereoPanner === 'function') {
            const panner = ctx.createStereoPanner();
            panner.pan.value = pan;
            src.connect(gain).connect(panner).connect(ctx.destination);
          } else {
            src.connect(gain).connect(ctx.destination);
          }
          this.activeCrySource = src;
          src.start();
          return;
        }
      } catch {
        // Fall through to HTMLAudio fallback
      }
    }

    if (typeof Audio !== 'undefined') {
      try {
        if (this.activeHtmlCry) this.activeHtmlCry.pause();
        const audio = new Audio(`/assets/audio/cries/${cryFile}`);
        audio.volume = vol;
        audio.playbackRate = rate;
        this.activeHtmlCry = audio;
        void audio.play().catch(() => {});
      } catch {
        // ignore in headless env
      }
    }
  }

  public playSfx(id: SoundEffectId, opts?: { pan?: number; volume?: number }): void {
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const vol = opts?.volume ?? 0.2;
    const panVal = Math.max(-1, Math.min(1, opts?.pan ?? 0));

    const tone = (
      freqStart: number,
      freqEnd: number,
      dur: number,
      type: OscillatorType = 'square',
      delay = 0,
      gainScale = 1
    ) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freqStart, now + delay);
      if (freqEnd !== freqStart) {
        osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), now + delay + dur);
      }
      gain.gain.setValueAtTime(vol * gainScale, now + delay);
      gain.gain.exponentialRampToValueAtTime(0.001, now + delay + dur);

      if (typeof ctx.createStereoPanner === 'function' && panVal !== 0) {
        const panner = ctx.createStereoPanner();
        panner.pan.value = panVal;
        osc.connect(gain).connect(panner).connect(ctx.destination);
      } else {
        osc.connect(gain).connect(ctx.destination);
      }
      osc.start(now + delay);
      osc.stop(now + delay + dur + 0.01);
    };

    const noise = (dur: number, delay = 0, highpass = 600) => {
      const len = Math.max(1, Math.floor(ctx.sampleRate * dur));
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = highpass;
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(vol * 0.8, now + delay);
      gain.gain.exponentialRampToValueAtTime(0.001, now + delay + dur);
      src.connect(filter).connect(gain).connect(ctx.destination);
      src.start(now + delay);
    };

    switch (id) {
      case 'ui_cursor':
        tone(980, 980, 0.04, 'square', 0, 0.5);
        break;
      case 'ui_confirm':
        tone(880, 1320, 0.07, 'square', 0, 0.6);
        break;
      case 'ui_cancel':
        tone(520, 340, 0.08, 'square', 0, 0.5);
        break;
      case 'ui_heal':
        [523.25, 523.25, 523.25, 440, 659.25].forEach((f, idx) =>
          tone(f, f, idx === 4 ? 0.28 : 0.12, 'triangle', idx * 0.14, 0.9)
        );
        break;
      case 'hit_normal':
        noise(0.11, 0, 500);
        tone(220, 90, 0.12, 'sawtooth', 0, 0.9);
        break;
      case 'hit_super':
        noise(0.16, 0, 900);
        tone(380, 110, 0.16, 'sawtooth', 0, 1.0);
        tone(760, 260, 0.12, 'square', 0.03, 0.8);
        break;
      case 'hit_nve':
        tone(160, 110, 0.1, 'triangle', 0, 0.7);
        break;
      case 'miss':
        tone(440, 190, 0.12, 'sine', 0, 0.45);
        break;
      case 'faint_drop':
        tone(360, 85, 0.28, 'sawtooth', 0, 0.8);
        break;
      case 'ball_throw':
        tone(260, 720, 0.16, 'sine', 0, 0.7);
        break;
      case 'ball_open':
        noise(0.14, 0, 1800);
        tone(540, 1240, 0.15, 'triangle', 0, 0.7);
        break;
      case 'ball_bounce':
        tone(210, 120, 0.07, 'triangle', 0, 0.75);
        break;
      case 'ball_shake':
        tone(340, 480, 0.06, 'square', 0, 0.45);
        tone(480, 320, 0.06, 'square', 0.06, 0.45);
        break;
      case 'ball_click':
        tone(900, 1450, 0.08, 'square', 0, 0.8);
        break;
      case 'caught_fanfare':
        [523.25, 659.25, 783.99, 1046.5].forEach((f, idx) =>
          tone(f, f, idx === 3 ? 0.35 : 0.11, 'square', idx * 0.11, 0.85)
        );
        break;
      case 'exp_tick':
        tone(1100, 1220, 0.03, 'triangle', 0, 0.3);
        break;
      case 'level_up':
        [587.33, 739.99, 880, 1174.66].forEach((f, idx) =>
          tone(f, f, idx === 3 ? 0.3 : 0.09, 'square', idx * 0.08, 0.9)
        );
        break;
      case 'stat_up':
        tone(330, 880, 0.24, 'triangle', 0, 0.75);
        break;
      case 'stat_down':
        tone(760, 220, 0.24, 'triangle', 0, 0.75);
        break;
      case 'status_brn':
        noise(0.18, 0, 1200);
        tone(260, 180, 0.18, 'sawtooth', 0, 0.6);
        break;
      case 'status_psn':
        tone(280, 200, 0.09, 'square', 0, 0.5);
        tone(240, 170, 0.09, 'square', 0.1, 0.5);
        break;
      case 'status_par':
        tone(980, 620, 0.06, 'sawtooth', 0, 0.65);
        tone(1120, 700, 0.06, 'sawtooth', 0.07, 0.65);
        break;
      case 'status_slp':
        tone(440, 330, 0.18, 'sine', 0, 0.5);
        break;
      case 'status_frz':
        tone(1400, 1800, 0.12, 'triangle', 0, 0.55);
        break;
      case 'status_confuse':
        tone(660, 880, 0.08, 'sine', 0, 0.5);
        tone(880, 520, 0.08, 'sine', 0.09, 0.5);
        break;
      case 'move_slash':
        noise(0.1, 0, 2200);
        tone(900, 280, 0.1, 'sawtooth', 0, 0.6);
        break;
      case 'move_beam':
        tone(480, 960, 0.24, 'sawtooth', 0, 0.65);
        break;
      case 'move_projectile':
        tone(560, 320, 0.14, 'triangle', 0, 0.6);
        break;
      case 'move_wave':
        noise(0.28, 0, 420);
        tone(180, 110, 0.26, 'sine', 0, 0.7);
        break;
      case 'move_pillar':
        noise(0.2, 0, 1400);
        tone(840, 180, 0.22, 'square', 0, 0.75);
        break;
      case 'move_orbit':
        tone(620, 860, 0.14, 'sine', 0, 0.5);
        break;
      default:
        noise(0.08, 0, 700);
        tone(300, 140, 0.09, 'square', 0, 0.65);
        break;
    }
  }

  public setLowHpAlert(active: boolean): void {
    if (typeof window === 'undefined') return;
    if (!active) {
      if (this.lowHpTimer !== null) {
        window.clearInterval(this.lowHpTimer);
        this.lowHpTimer = null;
      }
      return;
    }
    if (this.lowHpTimer !== null) return;
    const pulse = () => {
      const ctx = this.ensureContext();
      if (!ctx) return;
      const now = ctx.currentTime;
      for (const [f, d] of [
        [660, 0],
        [523, 0.14],
      ] as const) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'square';
        osc.frequency.setValueAtTime(f, now + d);
        gain.gain.setValueAtTime(0.07, now + d);
        gain.gain.exponentialRampToValueAtTime(0.001, now + d + 0.1);
        osc.connect(gain).connect(ctx.destination);
        osc.start(now + d);
        osc.stop(now + d + 0.11);
      }
    };
    pulse();
    this.lowHpTimer = window.setInterval(pulse, 850);
  }
}
