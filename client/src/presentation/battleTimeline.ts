import type { BattleVisualEvent } from '../core/battleEvents.ts';
import { windowScheduler, type Scheduler } from './animationQueue.ts';

export const GBA_FPS = 60;
export const FRAME_MS = 1000 / GBA_FPS;

export type BattleEventHandler = (
  event: BattleVisualEvent,
  ctx: {
    waitFrames: (frames: number) => Promise<void>;
    tweenFrames: (frames: number, onTick: (progress: number, frame: number) => void) => Promise<void>;
    isCancelled: () => boolean;
  }
) => Promise<void> | void;

/**
 * Sequential 60-FPS battle event & tween runner built on an injectable Scheduler.
 * Supports deterministic frame stepping in Node tests and smooth rAF tweens in browsers.
 */
export class BattleTimelinePlayer {
  private readonly scheduler: Scheduler;
  private generation = 0;
  private activeHandles = new Map<number, () => void>();

  constructor(scheduler: Scheduler = windowScheduler) {
    this.scheduler = scheduler;
  }

  public cancelAll(): void {
    this.generation += 1;
    const entries = [...this.activeHandles.entries()];
    this.activeHandles.clear();
    for (const [h, resolve] of entries) {
      this.scheduler.cancel(h);
      resolve();
    }
  }

  public isCancelled(token: number): boolean {
    return token !== this.generation;
  }

  public waitFrames(frames: number, token = this.generation): Promise<void> {
    if (frames <= 0 || this.isCancelled(token)) return Promise.resolve();
    const ms = Math.max(1, Math.round(frames * FRAME_MS));
    return new Promise((resolve) => {
      const handle = this.scheduler.schedule(() => {
        this.activeHandles.delete(handle);
        resolve();
      }, ms);
      this.activeHandles.set(handle, resolve);
    });
  }

  public tweenFrames(
    frames: number,
    onTick: (progress: number, frame: number) => void,
    token = this.generation
  ): Promise<void> {
    if (frames <= 0 || this.isCancelled(token)) {
      if (!this.isCancelled(token)) onTick(1, frames);
      return Promise.resolve();
    }

    const totalMs = frames * FRAME_MS;
    const useRaf =
      this.scheduler === windowScheduler &&
      typeof window !== 'undefined' &&
      typeof window.requestAnimationFrame === 'function';

    if (useRaf) {
      return new Promise((resolve) => {
        const start = performance.now();
        const step = (now: number) => {
          if (this.isCancelled(token)) {
            resolve();
            return;
          }
          const elapsed = now - start;
          const progress = Math.min(1, elapsed / totalMs);
          const frame = Math.min(frames, Math.floor((elapsed / totalMs) * frames));
          onTick(progress, frame);
          if (progress >= 1) {
            resolve();
          } else {
            window.requestAnimationFrame(step);
          }
        };
        window.requestAnimationFrame(step);
      });
    }

    // Deterministic scheduler-stepped tween for headless/unit tests
    return new Promise((resolve) => {
      let current = 0;
      let prevHandle: number | null = null;
      const stepNext = () => {
        if (prevHandle !== null) this.activeHandles.delete(prevHandle);
        if (this.isCancelled(token)) {
          resolve();
          return;
        }
        current += 1;
        onTick(Math.min(1, current / frames), current);
        if (current >= frames) {
          resolve();
          return;
        }
        const handle = this.scheduler.schedule(stepNext, Math.round(FRAME_MS));
        prevHandle = handle;
        this.activeHandles.set(handle, resolve);
      };
      const firstHandle = this.scheduler.schedule(stepNext, Math.round(FRAME_MS));
      prevHandle = firstHandle;
      this.activeHandles.set(firstHandle, resolve);
    });
  }

  public async playEvents(events: ReadonlyArray<BattleVisualEvent>, handler: BattleEventHandler): Promise<void> {
    const token = this.generation;
    const ctx = {
      waitFrames: (frames: number) => this.waitFrames(frames, token),
      tweenFrames: (frames: number, onTick: (p: number, f: number) => void) => this.tweenFrames(frames, onTick, token),
      isCancelled: () => this.isCancelled(token),
    };

    for (const ev of events) {
      if (this.isCancelled(token)) return;
      await handler(ev, ctx);
    }
  }
}

/** Exact pokefirered Poké Ball capture kinematics helper (34f throw, 4 damped bounces, 0..3 wobbles). */
export function ballBounceHeight(progress: number): number {
  // 4 bounces with decreasing amplitudes [40, 30, 20, 10] px
  const amps = [40, 30, 20, 10];
  const seg = progress * amps.length;
  const idx = Math.min(amps.length - 1, Math.floor(seg));
  const local = seg - idx;
  return Math.sin(local * Math.PI) * amps[idx];
}

export function ballWobbleAngleDeg(frameInWobble: number): number {
  // pokefirered DoShake: 8f right (-3/f -> ~33°), 1f hold, 13f left (~-21°), 1f hold, 5f return to 0°
  if (frameInWobble < 8) {
    return (frameInWobble / 8) * 33;
  }
  if (frameInWobble === 8) return 33;
  if (frameInWobble < 22) {
    const t = (frameInWobble - 9) / 13;
    return 33 - t * 54;
  }
  if (frameInWobble === 22) return -21;
  if (frameInWobble < 28) {
    const t = (frameInWobble - 23) / 5;
    return -21 + t * 21;
  }
  return 0;
}
