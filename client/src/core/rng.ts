/**
 * Injectable RNG boundary for deterministic simulation tests.
 * The browser passes `mathRandomRng`, preserving the original Math.random sequence.
 */
export interface Rng {
  /** Uniform float in [0, 1). */
  next(): number;
}

export const mathRandomRng: Rng = {
  next: () => Math.random(),
};

/** Mulberry32 PRNG: small, fast, deterministic for a given 32-bit seed. */
export function createSeededRng(seed: number): Rng {
  let state = seed >>> 0;
  return {
    next(): number {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    },
  };
}

/** Uniform integer in [0, maxExclusive), matching Math.floor(rng.next() * maxExclusive). */
export function randomInt(rng: Rng, maxExclusive: number): number {
  return Math.floor(rng.next() * maxExclusive);
}

/** A scripted RNG sequence for testing exact branches without depending on PRNG internals. */
export function createSequenceRng(values: number[]): Rng {
  let idx = 0;
  return {
    next(): number {
      return values[Math.min(idx++, values.length - 1)] ?? 0;
    },
  };
}
