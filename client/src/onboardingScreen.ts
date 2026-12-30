import { FireRedEngine } from './engine/fireredEngine';
import {
  drawBakedWalkFrame,
  SpriteBaker,
  type BakedCharacterOutput,
} from './spriteBaker';
import {
  BACKPACK_RAMPS,
  BOTTOM_OPTIONS,
  HAIR_OPTIONS,
  HAIR_RAMPS,
  HEADGEAR_OPTIONS,
  HEADGEAR_RAMPS,
  JACKET_RAMPS,
  PANTS_RAMPS,
  saveTrainerProfile,
  SKIN_RAMPS,
  TOP_OPTIONS,
  type BottomStyleId,
  type ColorRamp,
  type HairStyleId,
  type HeadgearId,
  type StarterSlug,
  type TopStyleId,
  type TrainerColorRamps,
  type TrainerGender,
  type TrainerProfile,
} from './trainerProfile';

export type OnboardingMode = 'onboarding' | 'customize';

interface StarterCardInfo {
  slug: StarterSlug;
  name: string;
  typeLabel: string;
  accent: string;
  tagline: string;
}

const STARTERS: StarterCardInfo[] = [
  {
    slug: 'charmander',
    name: 'CHARMANDER',
    typeLabel: 'FIRE',
    accent: '#ef4444',
    tagline: 'Loyal flame lizard. High Speed & Fire burst.',
  },
  {
    slug: 'squirtle',
    name: 'SQUIRTLE',
    typeLabel: 'WATER',
    accent: '#0ea5e9',
    tagline: 'Tactical tiny turtle. Solid Defense & Tide.',
  },
  {
    slug: 'bulbasaur',
    name: 'BULBASAUR',
    typeLabel: 'GRASS',
    accent: '#10b981',
    tagline: 'Steady seed partner. Leech & status control.',
  },
  {
    slug: 'pikachu',
    name: 'PIKACHU',
    typeLabel: 'ELECTRIC',
    accent: '#eab308',
    tagline: 'Agile PokéGrid icon. Fast Volt strikes.',
  },
];

const RANDOM_NAMES = ['NOVA', 'KAI', 'SORA', 'ARLO', 'LYRA', 'ZANE', 'MAYA', 'REX'];

export interface OnboardingCallbacks {
  onLiveAppearanceChange: (profile: TrainerProfile, baked: BakedCharacterOutput) => void;
  onComplete: (profile: TrainerProfile, baked: BakedCharacterOutput, mode: OnboardingMode) => void;
  onCancel?: () => void;
}

export class OnboardingScreen {
  private readonly root: HTMLElement;
  private step: number;
  private draft: TrainerProfile;
  private previewDirRow = 0; // 0: down, 1: up, 2: left, 3: right
  private previewTick = 0;
  private previewTimer: number | undefined;
  private baked: BakedCharacterOutput;

  constructor(
    container: HTMLElement,
    private readonly engine: FireRedEngine,
    private readonly baker: SpriteBaker,
    initialProfile: TrainerProfile,
    private readonly mode: OnboardingMode,
    private readonly callbacks: OnboardingCallbacks,
    private readonly starterLevel = 8
  ) {
    this.draft = structuredClone(initialProfile);
    this.step = mode === 'customize' ? 1 : 0;
    this.baked = this.baker.bakeCharacterAssets(this.draft);

    this.baker.preloadAll(() => {
      this.rebake(false);
      this.refreshVisualPreviews();
    });

    this.root = document.createElement('div');
    this.root.className = 'pg-lab-overlay';
    container.appendChild(this.root);

    this.render();
    this.previewTimer = window.setInterval(() => {
      this.previewTick = (this.previewTick + 1) % 4;
      this.paintWalkCanvas();
    }, 185);
  }

  private rebake(notifyLive = true): void {
    this.baked = this.baker.bakeCharacterAssets(this.draft);
    this.refreshVisualPreviews();
    if (notifyLive) {
      this.callbacks.onLiveAppearanceChange(structuredClone(this.draft), this.baked);
    }
  }

  private refreshVisualPreviews(): void {
    const cardImg = this.root.querySelector<HTMLImageElement>('#pg-baked-card-img');
    if (cardImg) cardImg.src = this.baked.cardDataUrl;
    this.paintWalkCanvas();
  }

  private paintWalkCanvas(): void {
    const canvas = this.root.querySelector<HTMLCanvasElement>('#pg-custom-walk-canvas');
    if (!canvas) return;
    const walkCycleCols = [0, 1, 0, 3];
    drawBakedWalkFrame(
      canvas,
      this.baked.bakedWalkCanvas,
      walkCycleCols[this.previewTick],
      this.previewDirRow
    );
  }

  private renderRampRow(
    label: string,
    field: keyof TrainerColorRamps,
    ramps: ColorRamp[]
  ): string {
    const currentId = this.draft.ramps[field].id;
    return `
      <div class="pg-ramp-row">
        <span class="pg-ramp-label">${label}</span>
        <div class="pg-ramp-dots">
          ${ramps
            .map(
              (r) => `
            <button
              type="button"
              class="pg-ramp-dot ${currentId === r.id ? 'active' : ''}"
              data-ramp-field="${field}"
              data-ramp-id="${r.id}"
              title="${r.label}"
              style="background:linear-gradient(135deg, ${r.highlight} 0%, ${r.base} 52%, ${r.shadow} 100%)"
            ></button>
          `
            )
            .join('')}
        </div>
      </div>
    `;
  }

  private finish(confirmed: boolean): void {
    if (this.previewTimer !== undefined) {
      window.clearInterval(this.previewTimer);
      this.previewTimer = undefined;
    }
    if (confirmed) {
      this.draft.name = this.draft.name.trim().toUpperCase().slice(0, 12) || 'RED';
      if (this.mode === 'onboarding') {
        this.draft.hasCompletedOnboarding = true;
      }
      saveTrainerProfile(this.draft);
      this.callbacks.onComplete(structuredClone(this.draft), this.baked, this.mode);
    } else {
      this.callbacks.onCancel?.();
    }
    this.root.classList.add('closing');
    window.setTimeout(() => this.root.remove(), 220);
  }

  private render(): void {
    const steps =
      this.mode === 'onboarding'
        ? ['PROF. OAK', 'TRAINER CARD', 'PARTNER', 'START']
        : ['TRAINER LOCKER'];

    const starterMeta = STARTERS.find((s) => s.slug === this.draft.starterSpecies) ?? STARTERS[0];

    let stageHtml = '';
    if (this.step === 0) {
      stageHtml = `
        <div class="pg-lab-oak-scene">
          <div class="pg-lab-spotlight">
            <img class="pg-lab-grid-floor" src="/assets/ui/v2/intro_grid_plate.png" alt="" />
            <img
              class="pg-lab-oak-portrait"
              src="/assets/ui/v2/onboard_prof_portrait.png"
              onerror="this.src='/assets/ui/trainers/professor_oak_front.png'"
              alt="Professor Oak"
            />
          </div>
          <div class="pg-lab-dialog-panel">
            <div class="pg-lab-speaker-tag">PROF. OAK · FIELD DIRECTOR</div>
            <div class="pg-lab-dialog-copy">
              <strong>Hello, there! Glad to meet you!</strong>
              <p>Welcome to the world of <b>PokéGrid</b>! First, let’s customize your Trainer Card and overworld sprite—then choose your starter partner.</p>
            </div>
            <div class="pg-lab-dialog-foot">
              <button type="button" class="pg-game-btn secondary" id="pg-onboard-skip">SKIP ▸</button>
              <button type="button" class="pg-game-btn primary" id="pg-onboard-next">LET'S BEGIN ▸</button>
            </div>
          </div>
        </div>
      `;
    } else if (this.step === 1) {
      stageHtml = `
        <div class="pg-locker-layout">
          <div class="pg-locker-preview-pane">
            <div class="pg-card-stand">
              <div class="pg-card-stand-head">
                <span>IDNo.${this.draft.trainerIdNo}</span>
                <strong>${this.draft.name || 'RED'}</strong>
              </div>
              <div class="pg-card-hero-stage">
                <img class="pg-card-pad" src="/assets/ui/v2/intro_grid_plate.png" alt="" />
                <img id="pg-baked-card-img" src="${this.baked.cardDataUrl}" alt="Trainer Card Sprite" />
              </div>
              <div class="pg-card-stand-foot">
                <span>${this.draft.gender.toUpperCase()}</span>
                <span>${(this.draft.miscId ?? this.draft.headgearId).toUpperCase()}</span>
              </div>
            </div>

            <div class="pg-walk-sync-dock">
              <div class="pg-walk-sync-title">WALK SPRITE SYNC (4×4)</div>
              <div class="pg-walk-sync-row">
                <button type="button" class="pg-dir-btn" id="pg-turn-left" title="Turn Left">◀</button>
                <canvas id="pg-custom-walk-canvas" width="76" height="76"></canvas>
                <button type="button" class="pg-dir-btn" id="pg-turn-right" title="Turn Right">▶</button>
              </div>
              <div class="pg-walk-dir-name">${(['DOWN', 'UP', 'LEFT', 'RIGHT'] as const)[this.previewDirRow]}</div>
            </div>
          </div>

          <div class="pg-locker-controls-pane">
            <div class="pg-locker-name-bar">
              <label for="pg-trainer-name">NAME</label>
              <input
                id="pg-trainer-name"
                type="text"
                maxlength="12"
                value="${this.draft.name}"
                placeholder="NAME"
              />
              <button type="button" class="pg-dir-btn" id="pg-rand-name" title="Random Name">🎲</button>
              <div class="pg-gender-toggle" role="group" aria-label="Trainer Body">
                <button type="button" class="pg-gender-btn ${this.draft.gender === 'boy' ? 'active' : ''}" data-gender="boy">BOY</button>
                <button type="button" class="pg-gender-btn ${this.draft.gender === 'girl' ? 'active' : ''}" data-gender="girl">GIRL</button>
              </div>
            </div>

            <div class="pg-locker-section">
              <div class="pg-locker-sec-title">01 · STYLE (${this.draft.gender.toUpperCase()})</div>

              <div class="pg-shape-pair">
                <div class="pg-shape-group">
                  <span>TOP</span>
                  <div class="pg-chip-row">
                    ${TOP_OPTIONS.map(
                      (t) => `
                      <button type="button" class="pg-shape-chip ${(this.draft.topId ?? 'jacket') === t.id ? 'active' : ''}" data-top="${t.id}">${t.label}</button>
                    `
                    ).join('')}
                  </div>
                </div>
                <div class="pg-shape-group">
                  <span>BOTTOM</span>
                  <div class="pg-chip-row">
                    ${BOTTOM_OPTIONS.map(
                      (b) => `
                      <button type="button" class="pg-shape-chip ${(this.draft.bottomId ?? (this.draft.gender === 'girl' ? 'skirt' : 'jeans')) === b.id ? 'active' : ''}" data-bottom="${b.id}">${b.label}</button>
                    `
                    ).join('')}
                  </div>
                </div>
                <div class="pg-shape-group">
                  <span>HAIR</span>
                  <div class="pg-chip-row">
                    ${HAIR_OPTIONS.map(
                      (h) => `
                      <button type="button" class="pg-shape-chip ${this.draft.hairId === h.id ? 'active' : ''}" data-hair="${h.id}">${h.label}</button>
                    `
                    ).join('')}
                  </div>
                </div>
                <div class="pg-shape-group">
                  <span>MISC</span>
                  <div class="pg-chip-row">
                    ${HEADGEAR_OPTIONS.filter((g) => g.group === 'std')
                      .map(
                        (g) => `
                      <button type="button" class="pg-shape-chip ${(this.draft.miscId ?? this.draft.headgearId) === g.id ? 'active' : ''}" data-gear="${g.id}">${g.label}</button>
                    `
                      )
                      .join('')}
                  </div>
                </div>
                <div class="pg-shape-group">
                  <span>FUNNY MISC</span>
                  <div class="pg-chip-row">
                    ${HEADGEAR_OPTIONS.filter((g) => g.group === 'funny')
                      .map(
                        (g) => `
                      <button type="button" class="pg-shape-chip funny ${(this.draft.miscId ?? this.draft.headgearId) === g.id ? 'active' : ''}" data-gear="${g.id}">${g.label}</button>
                    `
                      )
                      .join('')}
                  </div>
                </div>
              </div>
            </div>

            <div class="pg-locker-section">
              <div class="pg-locker-sec-title">02 · COLORS</div>
              ${this.renderRampRow('Skin', 'skin', SKIN_RAMPS)}
              ${this.renderRampRow('Top', 'jacket', JACKET_RAMPS)}
              ${this.renderRampRow('Bottom', 'pants', PANTS_RAMPS)}
              ${this.renderRampRow('Hair', 'hair', HAIR_RAMPS)}
              ${this.renderRampRow('Misc', 'headgear', HEADGEAR_RAMPS)}
              ${this.renderRampRow('Pack', 'backpack', BACKPACK_RAMPS)}
            </div>
          </div>
        </div>
        <div class="pg-lab-dialog-foot bottom-bar">
          ${
            this.mode === 'onboarding'
              ? `<button type="button" class="pg-game-btn secondary" id="pg-onboard-back">◀ BACK</button>
                 <div class="pg-btn-cluster">
                   <button type="button" class="pg-game-btn secondary" id="pg-onboard-skip-look">SKIP</button>
                   <button type="button" class="pg-game-btn primary" id="pg-onboard-next">PICK PARTNER ▸</button>
                 </div>`
              : `<button type="button" class="pg-game-btn secondary" id="pg-onboard-replay">REPLAY OAK</button>
                 <div class="pg-btn-cluster">
                   <button type="button" class="pg-game-btn secondary" id="pg-onboard-cancel">CANCEL</button>
                   <button type="button" class="pg-game-btn primary" id="pg-onboard-save">APPLY LOOK ✓</button>
                 </div>`
          }
        </div>
      `;
    } else if (this.step === 2) {
      stageHtml = `
        <div class="pg-starter-lab-wrap">
          <div class="pg-lab-banner-sub">CHOOSE YOUR FIRST PARTNER POKéMON · TAP TO HEAR CRY</div>
          <div class="pg-starter-bench">
            ${STARTERS.map(
              (st) => `
              <button
                type="button"
                class="pg-starter-pod ${this.draft.starterSpecies === st.slug ? 'selected' : ''}"
                data-starter="${st.slug}"
                style="--pod-accent:${st.accent}"
              >
                <span class="pg-pod-badge">${st.typeLabel}</span>
                <div class="pg-pod-stage">
                  <img class="pg-pod-mon" src="${this.engine.getSpriteUrl(st.slug, 'front', false)}" alt="${st.name}" />
                </div>
                <strong>${st.name}</strong>
                <p>${st.tagline}</p>
              </button>
            `
            ).join('')}
          </div>
          <div class="pg-lab-dialog-foot bottom-bar">
            <button type="button" class="pg-game-btn secondary" id="pg-onboard-back">◀ BACK</button>
            <button type="button" class="pg-game-btn primary" id="pg-onboard-next">FINAL PASS ▸</button>
          </div>
        </div>
      `;
    } else {
      stageHtml = `
        <div class="pg-pass-ready-scene">
          <div class="pg-lab-pass-plate">
            <div class="pg-pass-left-card">
              <img id="pg-baked-card-img" src="${this.baked.cardDataUrl}" alt="${this.draft.name}" />
            </div>
            <div class="pg-pass-right-info">
              <div class="pg-lab-speaker-tag">PASS ISSUED · ID #${this.draft.trainerIdNo}</div>
              <h2>WELCOME, ${this.draft.name || 'RED'}!</h2>
              <div class="pg-pass-rows">
                <div><span>STYLE</span><strong>${this.draft.gender.toUpperCase()} · ${(this.draft.topId ?? 'jacket').toUpperCase()}</strong></div>
                <div><span>LEAD MON</span><strong>${starterMeta.name} Lv.${this.starterLevel}</strong></div>
                <div><span>OVERWORLD</span><strong>SYNCED 4×4 WALK</strong></div>
              </div>
              <div class="pg-pass-sprites-row">
                <canvas id="pg-custom-walk-canvas" width="64" height="64"></canvas>
                <img class="pg-pass-mon" src="${this.engine.getSpriteUrl(starterMeta.slug, 'front', false)}" alt="${starterMeta.name}" />
              </div>
            </div>
          </div>
          <div class="pg-lab-dialog-foot bottom-bar">
            <button type="button" class="pg-game-btn secondary" id="pg-onboard-back">◀ BACK</button>
            <button type="button" class="pg-game-btn primary" id="pg-onboard-launch">ENTER POKéGRID WORLD ▸</button>
          </div>
        </div>
      `;
    }

    this.root.innerHTML = `
      <div class="pg-lab-frame">
        <div class="pg-lab-topbar">
          <div class="pg-lab-title">
            <img src="/assets/ui/v2/ui_btn_trainer.png" alt="" />
            <span>POKéGRID LAB // TRAINER INITIALIZATION</span>
          </div>
          <div class="pg-lab-steps">
            ${steps
              .map(
                (label, idx) => `
              <span class="pg-lab-step ${
                this.mode === 'customize' || idx === this.step
                  ? 'active'
                  : idx < this.step
                    ? 'done'
                    : ''
              }">0${idx + 1} ${label}</span>
            `
              )
              .join('')}
          </div>
        </div>
        <div class="pg-lab-body">
          ${stageHtml}
        </div>
      </div>
    `;

    this.bindEvents();
    this.paintWalkCanvas();
  }

  private bindEvents(): void {
    this.root.querySelector('#pg-onboard-skip')?.addEventListener('click', () => this.finish(true));
    this.root.querySelector('#pg-onboard-skip-look')?.addEventListener('click', () => {
      this.step = 2;
      this.render();
    });
    this.root.querySelector('#pg-onboard-back')?.addEventListener('click', () => {
      this.step = Math.max(0, this.step - 1);
      this.render();
    });
    this.root.querySelector('#pg-onboard-next')?.addEventListener('click', () => {
      const nameInput = this.root.querySelector<HTMLInputElement>('#pg-trainer-name');
      if (nameInput) this.draft.name = nameInput.value.toUpperCase().slice(0, 12) || 'RED';
      this.step = Math.min(3, this.step + 1);
      this.render();
    });
    this.root.querySelector('#pg-onboard-launch')?.addEventListener('click', () => {
      this.engine.playCry(this.draft.starterSpecies, 0.34);
      this.finish(true);
    });
    this.root.querySelector('#pg-onboard-save')?.addEventListener('click', () => this.finish(true));
    this.root.querySelector('#pg-onboard-cancel')?.addEventListener('click', () => this.finish(false));
    this.root.querySelector('#pg-onboard-replay')?.addEventListener('click', () => {
      this.step = 0;
      this.render();
    });

    const nameInput = this.root.querySelector<HTMLInputElement>('#pg-trainer-name');
    nameInput?.addEventListener('input', () => {
      this.draft.name = nameInput.value.toUpperCase().slice(0, 12);
      const standHead = this.root.querySelector('.pg-card-stand-head strong');
      if (standHead) standHead.textContent = this.draft.name || 'RED';
    });

    this.root.querySelector('#pg-rand-name')?.addEventListener('click', () => {
      const next = RANDOM_NAMES[Math.floor(Math.random() * RANDOM_NAMES.length)];
      this.draft.name = next;
      if (nameInput) nameInput.value = next;
      const standHead = this.root.querySelector('.pg-card-stand-head strong');
      if (standHead) standHead.textContent = next;
    });

    const turnOrder = [0, 2, 1, 3];
    this.root.querySelector('#pg-turn-left')?.addEventListener('click', () => {
      const pos = turnOrder.indexOf(this.previewDirRow);
      this.previewDirRow = turnOrder[(pos + 3) % 4];
      const lbl = this.root.querySelector('.pg-walk-dir-name');
      if (lbl) lbl.textContent = (['DOWN', 'UP', 'LEFT', 'RIGHT'] as const)[this.previewDirRow];
      this.paintWalkCanvas();
    });
    this.root.querySelector('#pg-turn-right')?.addEventListener('click', () => {
      const pos = turnOrder.indexOf(this.previewDirRow);
      this.previewDirRow = turnOrder[(pos + 1) % 4];
      const lbl = this.root.querySelector('.pg-walk-dir-name');
      if (lbl) lbl.textContent = (['DOWN', 'UP', 'LEFT', 'RIGHT'] as const)[this.previewDirRow];
      this.paintWalkCanvas();
    });

    this.root.querySelectorAll<HTMLElement>('[data-gender]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const gender = btn.dataset.gender as TrainerGender;
        if (!gender) return;
        this.draft.gender = gender;
        const gPreset = SpriteBaker.getDefaultGenderPreset(gender);
        this.draft.hairId = gPreset.hairId;
        this.rebake();
        this.render();
      });
    });

    this.root.querySelectorAll<HTMLElement>('[data-top]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const topId = btn.dataset.top as TopStyleId;
        if (!topId) return;
        this.draft.topId = topId;
        this.rebake();
        this.root.querySelectorAll('[data-top]').forEach((el) => {
          el.classList.toggle('active', (el as HTMLElement).dataset.top === topId);
        });
      });
    });

    this.root.querySelectorAll<HTMLElement>('[data-bottom]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const bottomId = btn.dataset.bottom as BottomStyleId;
        if (!bottomId) return;
        this.draft.bottomId = bottomId;
        this.rebake();
        this.root.querySelectorAll('[data-bottom]').forEach((el) => {
          el.classList.toggle('active', (el as HTMLElement).dataset.bottom === bottomId);
        });
      });
    });

    this.root.querySelectorAll<HTMLElement>('[data-hair]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const hairId = btn.dataset.hair as HairStyleId;
        if (!hairId) return;
        this.draft.hairId = hairId;
        this.rebake();
        this.root.querySelectorAll('[data-hair]').forEach((el) => {
          el.classList.toggle('active', (el as HTMLElement).dataset.hair === hairId);
        });
      });
    });

    this.root.querySelectorAll<HTMLElement>('[data-gear]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const gearId = btn.dataset.gear as HeadgearId;
        if (!gearId) return;
        this.draft.headgearId = gearId;
        this.draft.miscId = gearId;
        this.rebake();
        this.root.querySelectorAll('[data-gear]').forEach((el) => {
          el.classList.toggle('active', (el as HTMLElement).dataset.gear === gearId);
        });
        const footGear = this.root.querySelector('.pg-card-stand-foot span:last-child');
        if (footGear) footGear.textContent = gearId.toUpperCase();
      });
    });

    const rampPools: Record<keyof TrainerColorRamps, ColorRamp[]> = {
      skin: SKIN_RAMPS,
      hair: HAIR_RAMPS,
      headgear: HEADGEAR_RAMPS,
      jacket: JACKET_RAMPS,
      pants: PANTS_RAMPS,
      backpack: BACKPACK_RAMPS,
    };

    this.root.querySelectorAll<HTMLElement>('.pg-ramp-dot').forEach((dot) => {
      dot.addEventListener('click', () => {
        const field = dot.dataset.rampField as keyof TrainerColorRamps;
        const rampId = dot.dataset.rampId;
        if (!field || !rampId) return;
        const found = rampPools[field]?.find((r) => r.id === rampId);
        if (!found) return;
        this.draft.ramps[field] = found;
        this.rebake();
        this.root
          .querySelectorAll<HTMLElement>(`.pg-ramp-dot[data-ramp-field="${field}"]`)
          .forEach((el) => el.classList.toggle('active', el.dataset.rampId === rampId));
      });
    });

    this.root.querySelectorAll<HTMLElement>('.pg-starter-pod').forEach((pod) => {
      pod.addEventListener('click', () => {
        const slug = pod.dataset.starter as StarterSlug;
        if (!slug) return;
        this.draft.starterSpecies = slug;
        this.engine.playCry(slug, 0.34);
        this.root.querySelectorAll<HTMLElement>('.pg-starter-pod').forEach((el) => {
          el.classList.toggle('selected', el.dataset.starter === slug);
        });
      });
    });
  }
}
