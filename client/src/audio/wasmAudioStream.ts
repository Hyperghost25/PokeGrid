/**
 * Streams PCM rendered by the compiled FireRed decomp m4a mixer into Web Audio.
 * No synthesized or pre-converted SE/BGM assets: every sample comes from firered.wasm.
 */
import type { BattleSoundEngine } from './soundEngine.ts';
import type { FireRedWasmEngine } from '../wasm/fireredWasmClient.ts';

const CHUNK_FRAMES = 2048;
const MAX_LOOKAHEAD_SEC = 0.25;

export class WasmAudioStream {
  private readonly wasm: FireRedWasmEngine;
  private readonly sound: BattleSoundEngine;
  private gain: GainNode | null = null;
  private timer: number | null = null;
  private nextTime = 0;
  private activeSources = new Set<AudioBufferSourceNode>();

  constructor(wasm: FireRedWasmEngine, sound: BattleSoundEngine) {
    this.wasm = wasm;
    this.sound = sound;
  }

  public start(): void {
    this.stop();
    const ctx = this.sound.getContext();
    if (!ctx) return;

    const gain = ctx.createGain();
    gain.gain.value = 0.85;
    gain.connect(ctx.destination);
    this.gain = gain;
    this.nextTime = ctx.currentTime + 0.02;

    const schedule = () => {
      if (!this.gain) return;
      if (this.sound.muted) {
        this.gain.gain.value = 0;
        return;
      }
      if (ctx.state !== 'running') {
        this.nextTime = ctx.currentTime + 0.02;
        return;
      }
      this.gain.gain.value = 0.85;
      if (this.nextTime < ctx.currentTime) {
        this.nextTime = ctx.currentTime + 0.01;
      }

      // Keep at most MAX_LOOKAHEAD_SEC queued ahead of the audio clock so chunks
      // never race ahead of real time or pile up into glitchy overlaps.
      while (this.nextTime < ctx.currentTime + MAX_LOOKAHEAD_SEC) {
        const pcm = this.wasm.renderAudio(ctx.sampleRate, CHUNK_FRAMES);
        const frames = Math.min(CHUNK_FRAMES, pcm.length >> 1);
        if (frames <= 0) break;

        const buf = ctx.createBuffer(2, frames, ctx.sampleRate);
        const left = buf.getChannelData(0);
        const right = buf.getChannelData(1);
        for (let i = 0; i < frames; i++) {
          left[i] = pcm[i * 2] ?? 0;
          right[i] = pcm[i * 2 + 1] ?? 0;
        }

        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.connect(this.gain);
        this.activeSources.add(src);
        src.onended = () => {
          this.activeSources.delete(src);
          src.disconnect();
        };
        src.start(this.nextTime);
        this.nextTime += frames / ctx.sampleRate;
      }
    };

    schedule();
    this.timer = window.setInterval(schedule, 50);
  }

  public stop(): void {
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
    for (const src of this.activeSources) {
      try {
        src.stop();
      } catch {
        // already stopped
      }
      src.disconnect();
    }
    this.activeSources.clear();
    if (this.gain) {
      this.gain.disconnect();
      this.gain = null;
    }
  }
}
