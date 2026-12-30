import { FireRedEngine } from './engine/fireredEngine';

const STARTER_WAVE = ['pikachu', 'squirtle', 'charmander', 'bulbasaur'];
const LEGENDARY_BIRDS = ['articuno', 'zapdos', 'moltres'];
const LEGENDARY_PSYCHIC = 'mewtwo';
const FINALE_FALLBACK = 'deoxys';

interface ActiveParticleMon {
  img: HTMLImageElement;
  sx: number;
  sy: number;
  startTime: number;
  duration: number;
  startScale: number;
  endScale: number;
  curveAmp: number;
  spinSpeed: number;
  actionKind: 'starter' | 'normal' | 'bird' | 'psychic' | 'finale';
  frameCount?: number;
}

class PixelIntroAudio {
  private ctx: AudioContext | null = null;
  private activeNodes: AudioNode[] = [];

  public get isRunning(): boolean {
    return this.ctx?.state === 'running';
  }

  public ensureContext(): AudioContext | null {
    const Ctor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    if (!this.ctx) {
      this.ctx = new Ctor();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  public stopAll(): void {
    for (const n of this.activeNodes) {
      try {
        if ('stop' in n && typeof (n as OscillatorNode).stop === 'function') {
          (n as OscillatorNode).stop();
        }
        n.disconnect();
      } catch {
        // Ignore already-stopped nodes
      }
    }
    this.activeNodes = [];
  }

  /** Crisp 8-bit pixel swoosh (quantized pitch zip + short bit-crushed noise whoosh). */
  public playSwoosh(pitchScale = 1.0, volume = 0.08): void {
    const ctx = this.ensureContext();
    if (!ctx || ctx.state !== 'running') return;
    const now = ctx.currentTime;
    const dur = 0.16;

    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'square';
    const f0 = 310 * pitchScale;
    const f1 = 920 * pitchScale;
    osc.frequency.setValueAtTime(f0, now);
    osc.frequency.setValueAtTime(f0 * 1.35, now + 0.04);
    osc.frequency.setValueAtTime(f0 * 1.85, now + 0.08);
    osc.frequency.setValueAtTime(f1, now + 0.12);

    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(volume, now + 0.025);
    g.gain.exponentialRampToValueAtTime(0.001, now + dur);

    osc.connect(g);
    g.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + dur + 0.02);

    const len = Math.floor(ctx.sampleRate * dur);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const ch = buf.getChannelData(0);
    let hold = 0;
    for (let i = 0; i < len; i++) {
      if (i % 10 === 0) hold = Math.random() * 2 - 1;
      ch[i] = hold * Math.sin((i / len) * Math.PI);
    }
    const noise = ctx.createBufferSource();
    noise.buffer = buf;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(volume * 0.65, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + dur);
    noise.connect(ng);
    ng.connect(ctx.destination);
    noise.start(now);

    this.activeNodes.push(osc, g, noise, ng);
  }

  /** Legendary aura shimmer (elemental birds / psychic Mewtwo / radiant Arceus). */
  public playLegendaryShimmer(baseFreq: number): void {
    const ctx = this.ensureContext();
    if (!ctx || ctx.state !== 'running') return;
    const now = ctx.currentTime;
    const freqs = [baseFreq, baseFreq * 1.25, baseFreq * 1.5, baseFreq * 2];
    freqs.forEach((f, idx) => {
      const t = now + idx * 0.055;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(f, t);
      g.gain.setValueAtTime(0.08, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
      osc.connect(g);
      g.connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.18);
      this.activeNodes.push(osc, g);
    });
  }

  /** Heavy 8-bit impact thud + bit-crushed burst when grid lands on the impact frame. */
  public playImpactSlam(): void {
    const ctx = this.ensureContext();
    if (!ctx || ctx.state !== 'running') return;
    const now = ctx.currentTime;

    const sub = ctx.createOscillator();
    const subGain = ctx.createGain();
    sub.type = 'triangle';
    sub.frequency.setValueAtTime(220, now);
    sub.frequency.exponentialRampToValueAtTime(36, now + 0.30);
    subGain.gain.setValueAtTime(0.32, now);
    subGain.gain.exponentialRampToValueAtTime(0.001, now + 0.36);
    sub.connect(subGain);
    subGain.connect(ctx.destination);
    sub.start(now);
    sub.stop(now + 0.38);

    const bufLen = Math.floor(ctx.sampleRate * 0.24);
    const buf = ctx.createBuffer(1, bufLen, ctx.sampleRate);
    const data = buf.getChannelData(0);
    let hold = 0;
    for (let i = 0; i < bufLen; i++) {
      if (i % 14 === 0) hold = Math.random() * 2 - 1;
      data[i] = hold * (1 - i / bufLen);
    }
    const noise = ctx.createBufferSource();
    noise.buffer = buf;
    const nGain = ctx.createGain();
    nGain.gain.setValueAtTime(0.16, now);
    nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
    noise.connect(nGain);
    nGain.connect(ctx.destination);
    noise.start(now);

    this.activeNodes.push(sub, subGain, noise, nGain);
  }

  /** Bright 4-note 8-bit fanfare as POKEGRID logo snaps into place. */
  public playLogoFanfare(): void {
    const ctx = this.ensureContext();
    if (!ctx || ctx.state !== 'running') return;
    const now = ctx.currentTime;
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((freq, idx) => {
      const t = now + idx * 0.085;
      const dur = idx === notes.length - 1 ? 0.36 : 0.08;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'square';
      osc.frequency.setValueAtTime(freq, t);
      gain.gain.setValueAtTime(0.07, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t);
      osc.stop(t + dur + 0.02);
      this.activeNodes.push(osc, gain);
    });
  }
}

export class IntroScreen {
  private readonly root: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx2d: CanvasRenderingContext2D;
  private readonly sfxHint: HTMLElement;
  private readonly stage: HTMLElement;
  private readonly flashEl: HTMLElement;
  private readonly burstEl: HTMLImageElement;
  private readonly gridEl: HTMLImageElement;
  private readonly logoEl: HTMLImageElement;
  private readonly actionsEl: HTMLElement;
  private readonly audio = new PixelIntroAudio();

  private readonly spriteCache = new Map<string, HTMLImageElement>();
  private readonly animSheetCache = new Map<string, HTMLImageElement>();
  private arceusCustomImg: HTMLImageElement | null = null;
  private activeParticles: ActiveParticleMon[] = [];
  private timers: number[] = [];
  private rafId = 0;
  private finished = false;
  private readyToEnter = false;
  private lastRushSfxMs = 0;

  constructor(
    container: HTMLElement,
    private readonly engine: FireRedEngine,
    private readonly onComplete: () => void
  ) {
    this.root = document.createElement('div');
    this.root.className = 'pg-intro-overlay';
    this.root.innerHTML = `
      <canvas class="pg-intro-canvas" id="pg-intro-canvas"></canvas>
      <div class="pg-intro-sfx-hint" id="pg-intro-sfx-hint">🔊 TAP FOR 8-BIT SFX</div>
      <button class="pg-intro-skip" id="pg-intro-skip" type="button">SKIP ▸</button>
      <div class="pg-intro-stage" id="pg-intro-stage">
        <img class="pg-intro-grid" id="pg-intro-grid" src="/assets/ui/v2/intro_grid_plate.png" alt="" />
        <img class="pg-intro-burst" id="pg-intro-burst" src="/assets/ui/v2/intro_impact_burst.png" alt="" />
        <img class="pg-intro-logo" id="pg-intro-logo" src="/assets/ui/v2/logo_pokegrid.png" alt="PokéGrid" />
      </div>
      <div class="pg-intro-flash" id="pg-intro-flash"></div>
      <div class="pg-intro-actions" id="pg-intro-actions">
        <button class="pg-intro-enter" id="pg-intro-enter" type="button">▶ TAP TO ENTER WORLD</button>
        <button class="pg-intro-replay" id="pg-intro-replay" type="button">↻ REPLAY INTRO (SFX)</button>
      </div>
    `;
    container.appendChild(this.root);

    this.canvas = this.root.querySelector('#pg-intro-canvas')!;
    this.ctx2d = this.canvas.getContext('2d')!;
    this.sfxHint = this.root.querySelector('#pg-intro-sfx-hint')!;
    this.stage = this.root.querySelector('#pg-intro-stage')!;
    this.flashEl = this.root.querySelector('#pg-intro-flash')!;
    this.burstEl = this.root.querySelector('#pg-intro-burst')!;
    this.gridEl = this.root.querySelector('#pg-intro-grid')!;
    this.logoEl = this.root.querySelector('#pg-intro-logo')!;
    this.actionsEl = this.root.querySelector('#pg-intro-actions')!;

    this.resizeCanvas();
    window.addEventListener('resize', this.resizeCanvas);

    const unlockOnce = () => {
      this.audio.ensureContext();
      if (this.audio.isRunning) {
        this.sfxHint.classList.add('hidden');
      }
    };
    window.addEventListener('pointerdown', unlockOnce);
    window.addEventListener('keydown', unlockOnce);

    this.root.querySelector('#pg-intro-skip')!.addEventListener('click', (e) => {
      e.stopPropagation();
      this.dismiss();
    });
    this.root.querySelector('#pg-intro-enter')!.addEventListener('click', (e) => {
      e.stopPropagation();
      this.audio.ensureContext();
      this.audio.playLogoFanfare();
      this.dismiss();
    });
    this.root.querySelector('#pg-intro-replay')!.addEventListener('click', (e) => {
      e.stopPropagation();
      this.audio.ensureContext();
      this.sfxHint.classList.add('hidden');
      void this.playSequence();
    });

    this.root.addEventListener('click', () => {
      if (this.readyToEnter) {
        this.audio.ensureContext();
        this.audio.playLogoFanfare();
        this.dismiss();
      }
    });

    void this.playSequence();
  }

  private resizeCanvas = (): void => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.max(1, Math.floor(window.innerWidth * dpr));
    this.canvas.height = Math.max(1, Math.floor(window.innerHeight * dpr));
  };

  private clearTimers(): void {
    for (const id of this.timers) window.clearTimeout(id);
    this.timers = [];
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
  }

  private schedule(ms: number, fn: () => void): void {
    this.timers.push(window.setTimeout(fn, ms));
  }

  private loadSprite(slug: string): HTMLImageElement {
    const existing = this.spriteCache.get(slug);
    if (existing) return existing;
    const im = new Image();
    im.src = this.engine.getSpriteUrl(slug, 'front', false);
    this.spriteCache.set(slug, im);
    return im;
  }

  private loadAnimSheet(slug: string): HTMLImageElement {
    const existing = this.animSheetCache.get(slug);
    if (existing) return existing;
    const im = new Image();
    im.src = `/assets/ui/v2/intro_${slug}_sheet.png`;
    this.animSheetCache.set(slug, im);
    return im;
  }

  private checkCustomArceus(): Promise<HTMLImageElement | null> {
    if (this.arceusCustomImg) return Promise.resolve(this.arceusCustomImg);
    return new Promise((resolve) => {
      const im = new Image();
      im.onload = () => {
        this.arceusCustomImg = im;
        resolve(im);
      };
      im.onerror = () => resolve(null);
      im.src = '/assets/ui/v2/intro_arceus.png';
    });
  }

  /** Uniform 360-degree golden-angle spawn projected onto outer screen perimeter (covers all edges AND all 4 corners). */
  private pickRadialSpawn(idx: number): { sx: number; sy: number } {
    const w = this.canvas.width;
    const h = this.canvas.height;
    const pad = Math.max(w, h) * 0.12;
    const angle = idx * 2.39996323 + (Math.random() - 0.5) * 0.18;
    const dx = Math.cos(angle);
    const dy = Math.sin(angle);
    const rx = w * 0.5 + pad;
    const ry = h * 0.5 + pad;
    const scaleToBox = Math.min(
      rx / Math.max(1e-5, Math.abs(dx)),
      ry / Math.max(1e-5, Math.abs(dy))
    );
    return {
      sx: w * 0.5 + dx * scaleToBox,
      sy: h * 0.46 + dy * scaleToBox,
    };
  }

  private spawnMon(
    img: HTMLImageElement,
    opts: {
      sx: number;
      sy: number;
      duration: number;
      startScale: number;
      endScale?: number;
      curveAmp?: number;
      spinSpeed?: number;
      actionKind?: ActiveParticleMon['actionKind'];
      frameCount?: number;
    }
  ): void {
    this.activeParticles.push({
      img,
      sx: opts.sx,
      sy: opts.sy,
      startTime: performance.now(),
      duration: opts.duration,
      startScale: opts.startScale,
      endScale: opts.endScale ?? 0.04,
      curveAmp: opts.curveAmp ?? 0,
      spinSpeed: opts.spinSpeed ?? 0,
      actionKind: opts.actionKind ?? 'normal',
      frameCount: opts.frameCount ?? 1,
    });
  }

  private renderLoop = (): void => {
    if (this.finished) return;
    const now = performance.now();
    const ctx = this.ctx2d;
    const w = this.canvas.width;
    const h = this.canvas.height;
    const cx = w * 0.5;
    const cy = h * 0.46;

    // Pure white background
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.imageSmoothingEnabled = false;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const baseSize = Math.min(w, h) * 0.17;

    const alive: ActiveParticleMon[] = [];
    for (const p of this.activeParticles) {
      const t = (now - p.startTime) / p.duration;
      if (t >= 1) continue;
      alive.push(p);

      if (!p.img.complete || p.img.naturalWidth === 0) continue;

      let x = cx;
      let y = cy;
      let scaleX = p.startScale;
      let scaleY = p.startScale;
      let alpha = 1;
      let rot = 0;

      if (p.actionKind === 'starter') {
        // FireRed DoBounceEffect hop + TipLeft tilt + BigToSmall shrink
        const ease = t * t * (0.3 + 0.7 * t);
        const hop = Math.abs(Math.sin(t * Math.PI * 3)) * 18 * dpr * (1 - ease);
        x = p.sx + (cx - p.sx) * ease;
        y = p.sy + (cy - p.sy) * ease - hop;
        const s = p.startScale + (p.endScale - p.startScale) * ease;
        // FireRed TipLeft/TipRight (-3..+3)
        rot = Math.sin(t * Math.PI * 6) * 0.09 * (1 - ease);
        scaleX = s;
        scaleY = s;
        alpha = t > 0.88 ? Math.max(0, (1 - t) / 0.12) : 1;
      } else if (p.actionKind === 'bird') {
        // Real 8-frame animated Legendary Bird showcase (clamped safely inside viewport, no squish/aura)
        const halfDraw = baseSize * p.startScale * 0.55;
        const hoverX = Math.max(halfDraw, Math.min(w - halfDraw, cx + (p.sx - cx) * 0.32));
        const hoverY = Math.max(halfDraw + 18 * dpr, Math.min(h - halfDraw, cy + (p.sy - cy) * 0.28));
        if (t < 0.22) {
          const u = t / 0.22;
          const ease = 1 - Math.pow(1 - u, 2);
          x = p.sx + (hoverX - p.sx) * ease;
          y = p.sy + (hoverY - p.sy) * ease;
          scaleX = p.startScale;
          scaleY = p.startScale;
        } else if (t < 0.78) {
          const phase = (t - 0.22) / 0.56;
          x = hoverX;
          y = hoverY + Math.sin(phase * Math.PI * 2) * 5 * dpr;
          scaleX = p.startScale;
          scaleY = p.startScale;
        } else {
          const u = (t - 0.78) / 0.22;
          const ease = u * u * u;
          x = hoverX + (cx - hoverX) * ease;
          y = hoverY + (cy - hoverY) * ease;
          const s = p.startScale * (1 - ease) + p.endScale * ease;
          scaleX = s;
          scaleY = s;
          alpha = Math.max(0, 1 - Math.max(0, (u - 0.75) * 4));
        }
      } else if (p.actionKind === 'psychic' || p.actionKind === 'finale') {
        // Real 8-frame animated Mewtwo / Finale showcase
        const hoverX = cx;
        const hoverY = p.actionKind === 'finale' ? cy - 18 * dpr : cy - 10 * dpr;
        if (t < 0.20) {
          const u = t / 0.20;
          const ease = 1 - Math.pow(1 - u, 3);
          x = p.sx + (hoverX - p.sx) * ease;
          y = p.sy + (hoverY - p.sy) * ease;
          scaleX = p.startScale;
          scaleY = p.startScale;
        } else if (t < 0.78) {
          const phase = (t - 0.20) / 0.58;
          x = hoverX;
          y = hoverY + Math.sin(phase * Math.PI * 2) * 4 * dpr;
          scaleX = p.startScale;
          scaleY = p.startScale;
        } else {
          const u = (t - 0.78) / 0.22;
          const ease = u * u * u;
          x = hoverX + (cx - hoverX) * ease;
          y = hoverY + (cy - hoverY) * ease;
          const s = p.startScale * (1 - ease) + p.endScale * ease;
          scaleX = s;
          scaleY = s;
          alpha = Math.max(0, 1 - Math.max(0, (u - 0.75) * 4));
        }
      } else {
        // Common Pokemon: radial 360-deg BigToSmall + SpinShrink into center
        const ease = t * t * (0.35 + 0.65 * t);
        const perpX = -(p.sy - cy);
        const perpY = p.sx - cx;
        const len = Math.hypot(perpX, perpY) || 1;
        const curve = Math.sin(t * Math.PI) * p.curveAmp * dpr;
        x = p.sx + (cx - p.sx) * ease + (perpX / len) * curve;
        y = p.sy + (cy - p.sy) * ease + (perpY / len) * curve;
        const s = p.startScale + (p.endScale - p.startScale) * ease;
        scaleX = s;
        scaleY = s;
        rot = p.spinSpeed * ease;
        alpha = t > 0.86 ? Math.max(0, (1 - t) / 0.14) : 1;
      }

      const drawW = baseSize * scaleX;
      const drawH = baseSize * scaleY;

      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(x, y);
      if (rot !== 0) ctx.rotate(rot);

      const fc = p.frameCount ?? 1;
      if (fc > 1) {
        const frameIdx = Math.min(fc - 1, Math.floor((t / 0.82) * fc));
        const fw = p.img.naturalWidth / fc;
        const fh = p.img.naturalHeight;
        ctx.drawImage(p.img, frameIdx * fw, 0, fw, fh, -drawW / 2, -drawH / 2, drawW, drawH);
      } else {
        ctx.drawImage(p.img, -drawW / 2, -drawH / 2, drawW, drawH);
      }
      ctx.restore();
    }
    this.activeParticles = alive;

    this.rafId = requestAnimationFrame(this.renderLoop);
  };

  public async playSequence(): Promise<void> {
    if (this.finished) return;
    this.clearTimers();
    this.audio.stopAll();
    this.activeParticles = [];
    this.readyToEnter = false;
    this.lastRushSfxMs = 0;

    this.stage.className = 'pg-intro-stage';
    this.flashEl.className = 'pg-intro-flash';
    this.burstEl.className = 'pg-intro-burst';
    this.gridEl.className = 'pg-intro-grid';
    this.logoEl.className = 'pg-intro-logo';
    this.actionsEl.className = 'pg-intro-actions';

    if (this.audio.isRunning) {
      this.sfxHint.classList.add('hidden');
    }

    const prioritySlugs = [...STARTER_WAVE, ...LEGENDARY_BIRDS, LEGENDARY_PSYCHIC, FINALE_FALLBACK];
    prioritySlugs.forEach((s) => this.loadSprite(s));
    [...LEGENDARY_BIRDS, LEGENDARY_PSYCHIC, FINALE_FALLBACK].forEach((s) => this.loadAnimSheet(s));
    const arceusImg = await this.checkCustomArceus();

    const excluded = new Set([
      ...STARTER_WAVE,
      ...LEGENDARY_BIRDS,
      LEGENDARY_PSYCHIC,
      FINALE_FALLBACK,
      'mew',
      'lugia',
      'ho_oh',
      'celebi',
      'kyogre',
      'groudon',
      'rayquaza',
      'jirachi',
    ]);
    const allSpecies = Object.keys(this.engine.db.species ?? {});
    const commonSlugs = allSpecies.filter((s) => !excluded.has(s));
    commonSlugs.forEach((s) => this.loadSprite(s));

    this.rafId = requestAnimationFrame(this.renderLoop);

    const w = this.canvas.width;
    const h = this.canvas.height;
    const pad = Math.max(w, h) * 0.12;

    // 1. Slow iconic wave: Pikachu -> Squirtle -> Charmander -> Bulbasaur (FireRed hop + cry + swoosh)
    const iconicDefs: Array<{ slug: string; timeMs: number; sx: number; sy: number; pitch: number }> = [
      { slug: 'pikachu', timeMs: 60, sx: -pad, sy: h * 0.28, pitch: 1.05 },
      { slug: 'squirtle', timeMs: 760, sx: w + pad, sy: h * 0.30, pitch: 0.92 },
      { slug: 'charmander', timeMs: 1460, sx: -pad, sy: h * 0.72, pitch: 1.15 },
      { slug: 'bulbasaur', timeMs: 2050, sx: w + pad, sy: h * 0.72, pitch: 0.86 },
    ];

    for (const st of iconicDefs) {
      this.schedule(st.timeMs, () => {
        if (!this.engine.db.species[st.slug]) return;
        this.spawnMon(this.loadSprite(st.slug), {
          sx: st.sx,
          sy: st.sy,
          duration: 820,
          startScale: 2.35,
          endScale: 0.05,
          actionKind: 'starter',
        });
        this.audio.playSwoosh(st.pitch, 0.10);
        if (this.audio.isRunning) this.engine.playCry(st.slug, 0.26);
      });
    }

    // 2. Accelerating 360-degree rush covering EVERY remaining Pokemon across all edges & corners
    const rushStartMs = 2480;
    const totalRushMs = 2600;
    commonSlugs.forEach((slug, idx) => {
      const progress = idx / Math.max(1, commonSlugs.length - 1);
      const tNorm = Math.pow(progress, 0.65);
      const spawnAt = rushStartMs + Math.round(tNorm * totalRushMs);
      this.schedule(spawnAt, () => {
        const { sx, sy } = this.pickRadialSpawn(idx);
        const dur = Math.round(640 - 210 * progress);
        this.spawnMon(this.loadSprite(slug), {
          sx,
          sy,
          duration: dur,
          startScale: 1.85 - 0.30 * progress,
          endScale: 0.04,
          curveAmp: (idx % 2 === 0 ? 1 : -1) * 16,
          spinSpeed: idx % 5 === 0 ? (idx % 2 === 0 ? 0.55 : -0.55) : 0,
          actionKind: 'normal',
        });
        const now = performance.now();
        if (now - this.lastRushSfxMs > 68) {
          this.lastRushSfxMs = now;
          this.audio.playSwoosh(0.85 + progress * 0.85, 0.065);
        }
      });
    });

    // 3. Legendaries perform real 8-frame pixel-art animations + cries before entering
    const birdsAt = rushStartMs + totalRushMs + 220;
    const birdSpots = [
      { slug: 'articuno', sx: -pad, sy: h * 0.16, freq: 587 },
      { slug: 'zapdos', sx: w * 0.5, sy: -pad, freq: 698 },
      { slug: 'moltres', sx: w + pad, sy: h * 0.16, freq: 784 },
    ];
    birdSpots.forEach((b, idx) => {
      this.schedule(birdsAt + idx * 140, () => {
        if (!this.engine.db.species[b.slug]) return;
        const sheet = this.loadAnimSheet(b.slug);
        const readySheet = sheet.complete && sheet.naturalWidth >= 256;
        this.spawnMon(readySheet ? sheet : this.loadSprite(b.slug), {
          sx: b.sx,
          sy: b.sy,
          duration: 1320,
          startScale: 1.95,
          endScale: 0.05,
          actionKind: 'bird',
          frameCount: readySheet ? 8 : 1,
        });
        this.audio.playLegendaryShimmer(b.freq);
        if (idx === 1 && this.audio.isRunning) this.engine.playCry(b.slug, 0.30);
      });
    });

    const mewtwoAt = birdsAt + 1080;
    this.schedule(mewtwoAt, () => {
      if (!this.engine.db.species[LEGENDARY_PSYCHIC]) return;
      const sheet = this.loadAnimSheet(LEGENDARY_PSYCHIC);
      const readySheet = sheet.complete && sheet.naturalWidth >= 256;
      this.spawnMon(readySheet ? sheet : this.loadSprite(LEGENDARY_PSYCHIC), {
        sx: w * 0.5,
        sy: h + pad,
        duration: 1280,
        startScale: 2.15,
        endScale: 0.05,
        actionKind: 'psychic',
        frameCount: readySheet ? 8 : 1,
      });
      this.audio.playLegendaryShimmer(440);
      if (this.audio.isRunning) this.engine.playCry(LEGENDARY_PSYCHIC, 0.32);
    });

    // 4. Finale: custom Arceus (if present) or animated 8-frame Deoxys sheet goes in last
    const finaleAt = mewtwoAt + 1080;
    this.schedule(finaleAt, () => {
      const sheet = this.loadAnimSheet(FINALE_FALLBACK);
      const readySheet = !arceusImg && sheet.complete && sheet.naturalWidth >= 256;
      const finaleImg = arceusImg ?? (readySheet ? sheet : this.loadSprite(FINALE_FALLBACK));
      this.spawnMon(finaleImg, {
        sx: w * 0.5,
        sy: -pad,
        duration: 1320,
        startScale: 2.25,
        endScale: 0.04,
        actionKind: 'finale',
        frameCount: readySheet ? 8 : 1,
      });
      this.audio.playLegendaryShimmer(880);
      if (!arceusImg && this.audio.isRunning) this.engine.playCry(FINALE_FALLBACK, 0.32);
    });

    // 5. Impact frame right as the finale Pokemon compresses into the center
    const impactAt = finaleAt + 1260;
    this.schedule(impactAt, () => {
      this.flashEl.classList.add('impact');
      this.burstEl.classList.add('active');
      this.stage.classList.add('shake');
      this.audio.playImpactSlam();
    });

    // 6. Grid lands on the impact point
    this.schedule(impactAt + 100, () => {
      this.gridEl.classList.add('landed');
    });

    // 7. POKEGRID logo reveals over the landed grid
    this.schedule(impactAt + 420, () => {
      this.logoEl.classList.add('revealed');
      this.audio.playLogoFanfare();
    });

    // 8. Title ready
    this.schedule(impactAt + 880, () => {
      this.readyToEnter = true;
      this.actionsEl.classList.add('visible');
    });
  }

  public dismiss(): void {
    if (this.finished) return;
    this.finished = true;
    this.clearTimers();
    this.audio.stopAll();
    window.removeEventListener('resize', this.resizeCanvas);
    this.root.classList.add('closing');
    window.setTimeout(() => {
      this.root.remove();
      this.onComplete();
    }, 300);
  }
}
