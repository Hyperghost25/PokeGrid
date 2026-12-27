/** Injectable timer boundary so presentation timing is testable without real clocks. */
export interface Scheduler {
  schedule(fn: () => void, ms: number): number;
  cancel(handle: number): void;
}

export const windowScheduler: Scheduler = {
  schedule(fn: () => void, ms: number): number {
    return (typeof window !== 'undefined' ? window : globalThis).setTimeout(fn, ms) as unknown as number;
  },
  cancel(handle: number): void {
    (typeof window !== 'undefined' ? window : globalThis).clearTimeout(handle);
  },
};

/** Coalesces delayed presentation callbacks by key (e.g., particle cleanup, battle steps). */
export class AnimationQueue {
  private readonly pending = new Map<string, number>();
  private readonly scheduler: Scheduler;

  constructor(scheduler: Scheduler = windowScheduler) {
    this.scheduler = scheduler;
  }

  public after(key: string, ms: number, fn: () => void): void {
    this.cancel(key);
    const handle = this.scheduler.schedule(() => {
      this.pending.delete(key);
      fn();
    }, ms);
    this.pending.set(key, handle);
  }

  public cancel(key: string): void {
    const handle = this.pending.get(key);
    if (handle === undefined) return;
    this.scheduler.cancel(handle);
    this.pending.delete(key);
  }

  public clearAll(): void {
    for (const key of [...this.pending.keys()]) this.cancel(key);
  }
}
