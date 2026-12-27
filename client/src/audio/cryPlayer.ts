import type { FireRedDatabase } from '../data/fireredTypes.ts';

/** DOM audio I/O for Pokémon cries; isolated from all simulation math. */
export class CryPlayer {
  private activeCryAudio: HTMLAudioElement | null = null;

  public play(db: FireRedDatabase, speciesSlug: string, volume = 0.38): void {
    if (typeof Audio === 'undefined') return;
    const cryFile = db.species[speciesSlug]?.cry;
    if (!cryFile) return;
    try {
      if (this.activeCryAudio) {
        this.activeCryAudio.pause();
      }
      const audio = new Audio(`/assets/audio/cries/${cryFile}`);
      audio.volume = volume;
      this.activeCryAudio = audio;
      void audio.play().catch(() => {
        // Ignore browser autoplay restrictions before user gesture
      });
    } catch {
      // Non-browser environment (e.g., Node smoke test)
    }
  }
}
