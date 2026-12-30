import {
  defaultStatStages,
  FireRedEngine,
  type MonInstance,
} from './engine/fireredEngine';
import type { BakedCharacterOutput } from './spriteBaker';
import {
  ARCHETYPE_PRESETS,
  createDefaultProfile,
  type StarterSlug,
  type TrainerProfile,
} from './trainerProfile';
import type { BuildingSpec, Direction } from './types';

export interface BagInventory {
  capsules: {
    poke_ball: number;
    great_ball: number;
    ultra_ball: number;
    master_ball: number;
  };
  items: {
    potion: number;
    soda_pop: number;
    full_restore: number;
    revive: number;
  };
  keyItems: string[];
}

export interface BadgeInfo {
  id: string;
  name: string;
  zone: string;
  earned: boolean;
}

export interface HudCallbacks {
  onToast: (msg: string, ms?: number) => void;
  onBattleStateChanged: (inBattle: boolean) => void;
  onOpenAdminFromCard?: () => void;
  onOpenCustomizer?: () => void;
}

type BagPocket = 'items' | 'balls' | 'key';
type PartyContext = 'overworld' | 'bag-item' | 'battle-switch';

export class GameHud {
  private readonly layer: HTMLElement;
  private readonly zoneTitleEl: HTMLElement;
  private readonly zoneSubEl: HTMLElement;
  private readonly dialogueBox: HTMLElement;
  private readonly dialogueTextEl: HTMLElement;
  private readonly dialogueActionsEl: HTMLElement;
  private readonly modalOverlay: HTMLElement;
  private readonly modalWindow: HTMLElement;
  private readonly modalBody: HTMLElement;
  private readonly battleOverlay: HTMLElement;

  public party: MonInstance[];

  public bag: BagInventory = {
    capsules: { poke_ball: 8, great_ball: 3, ultra_ball: 1, master_ball: 1 },
    items: { potion: 5, soda_pop: 2, full_restore: 1, revive: 2 },
    keyItems: ['town_map', 'bicycle', 'fame_checker'],
  };

  public badges: BadgeInfo[] = [
    { id: 'flame', name: 'Flame Crest', zone: 'Main Gate', earned: true },
    { id: 'tide', name: 'Tide Drop', zone: 'Fountain Lawn', earned: true },
    { id: 'leaf', name: 'Leaf Star', zone: 'Botanical Park', earned: false },
    { id: 'spark', name: 'Spark Burst', zone: 'Tech Block', earned: false },
    { id: 'stone', name: 'Stone Shield', zone: 'Hostel Quad', earned: false },
    { id: 'gale', name: 'Gale Prism', zone: 'Sports Ground', earned: false },
    { id: 'frost', name: 'Frost Core', zone: 'Library Wing', earned: false },
    { id: 'crown', name: 'Apex Crest', zone: 'Auditorium', earned: false },
  ];

  public stepsWalked = 0;
  public creaturesCaught = 3;
  public trainerProfile: TrainerProfile = createDefaultProfile({ hasCompletedOnboarding: true });
  private bakedCardDataUrl: string | null = null;

  private activeModal: 'party' | 'bag' | 'trainer' | null = null;
  private partyContext: PartyContext = 'overworld';
  private partyReturnToBag = false;
  private forcedBattleSwitch = false;
  private bagOpenedFromBattle = false;
  private bagPocket: BagPocket = 'items';
  private selectedBagSlug: string = 'potion';
  private pendingItemSlug: string | null = null;

  private battleEnemy: MonInstance | null = null;
  private battleMode: 'root' | 'fight' | 'busy' = 'root';
  private battleMessage = '';
  private battleTurn = 1;
  private selectedMoveIdx = 0;
  private activeParticleTag: string | null = null;
  private activeBallSlug: string | null = null;

  constructor(
    rootContainer: HTMLElement,
    private readonly engine: FireRedEngine,
    private readonly callbacks: HudCallbacks
  ) {
    const starter1 = this.engine.createMon('charmander', 8);
    const starter2 = this.engine.createMon('pikachu', 6);
    const starter3 = this.engine.createMon('squirtle', 5);
    starter3.status = 'psn';
    this.party = [starter1, starter2, starter3];

    this.layer = document.createElement('div');
    this.layer.className = 'firered-hud-layer';
    this.layer.innerHTML = `
      <div class="fr-zone-banner" id="fr-zone-banner">
        <div class="fr-zone-title" id="fr-zone-title">RESIDENTIAL STREET</div>
        <div class="fr-zone-sub" id="fr-zone-sub">GRID (102, 100) · DOWN</div>
      </div>

      <div class="fr-mobile-dock" aria-label="Overworld Menu">
        <button class="fr-icon-btn" id="fr-btn-party" title="Team Party">
          <img src="/assets/ui/v2/ui_btn_party.png" alt="Team" />
          <span>TEAM</span>
        </button>
        <button class="fr-icon-btn" id="fr-btn-bag" title="Adventure Bag">
          <img src="/assets/ui/v2/ui_btn_bag.png" alt="Bag" />
          <span>BAG</span>
        </button>
        <button class="fr-icon-btn" id="fr-btn-trainer" title="Trainer Card">
          <img src="/assets/ui/v2/ui_btn_trainer.png" alt="Card" />
          <span>CARD</span>
        </button>
        <button class="fr-icon-btn" id="fr-btn-compass" title="Paper Mario Spin / Gyro">
          <img src="/assets/ui/v2/ui_btn_compass.png" alt="Spin" />
          <span id="fr-compass-lbl">SPIN</span>
        </button>
      </div>

      <div class="fr-dialogue-wrap" id="fr-dialogue-wrap">
        <div class="fr-dialogue-frame">
          <p class="fr-dialogue-text" id="fr-dialogue-text"></p>
          <div class="fr-dialogue-actions" id="fr-dialogue-actions"></div>
          <img class="fr-dialogue-arrow" src="/assets/ui/ui_widget_arrow_down.png" alt="" />
        </div>
      </div>

      <div class="fr-modal-backdrop" id="fr-modal-backdrop">
        <div class="fr-modal-window" id="fr-modal-window">
          <div class="fr-modal-body" id="fr-modal-body"></div>
        </div>
      </div>

      <div class="fr-battle-overlay" id="fr-battle-overlay"></div>
    `;
    rootContainer.appendChild(this.layer);

    this.zoneTitleEl = this.layer.querySelector('#fr-zone-title')!;
    this.zoneSubEl = this.layer.querySelector('#fr-zone-sub')!;
    this.dialogueBox = this.layer.querySelector('#fr-dialogue-wrap')!;
    this.dialogueTextEl = this.layer.querySelector('#fr-dialogue-text')!;
    this.dialogueActionsEl = this.layer.querySelector('#fr-dialogue-actions')!;
    this.modalOverlay = this.layer.querySelector('#fr-modal-backdrop')!;
    this.modalWindow = this.layer.querySelector('#fr-modal-window')!;
    this.modalBody = this.layer.querySelector('#fr-modal-body')!;
    this.battleOverlay = this.layer.querySelector('#fr-battle-overlay')!;

    this.layer.querySelector('#fr-btn-party')!.addEventListener('click', () => this.openModal('party'));
    this.layer.querySelector('#fr-btn-bag')!.addEventListener('click', () => this.openBag(false));
    this.layer.querySelector('#fr-btn-trainer')!.addEventListener('click', () => this.openModal('trainer'));
    this.modalOverlay.addEventListener('click', (e) => {
      if (e.target === this.modalOverlay && !this.forcedBattleSwitch) {
        this.closeModal();
      }
    });
  }

  public bindCompassAction(handler: () => void): void {
    this.layer.querySelector('#fr-btn-compass')!.addEventListener('click', handler);
  }

  public setCompassActive(active: boolean, label?: string): void {
    const btn = this.layer.querySelector('#fr-btn-compass')!;
    btn.classList.toggle('active', active);
    const lbl = this.layer.querySelector('#fr-compass-lbl')!;
    lbl.textContent = label ?? (active ? 'SPIN ON' : 'SPIN');
  }

  public setDockVisible(visible: boolean): void {
    const dock = this.layer.querySelector('.fr-mobile-dock') as HTMLElement | null;
    if (dock) dock.style.display = visible ? 'flex' : 'none';
  }

  public updateZoneBanner(zoneName: string, row: number, col: number, facing: Direction): void {
    this.zoneTitleEl.textContent = zoneName.toUpperCase();
    this.zoneSubEl.textContent = `GRID (${row}, ${col}) · ${facing.toUpperCase()}`;
  }

  public recordStep(): void {
    this.stepsWalked += 1;
  }

  public isDialogueOpen(): boolean {
    return this.dialogueBox.classList.contains('visible');
  }

  public isOverlayOpen(): boolean {
    return this.activeModal !== null || this.battleEnemy !== null || this.isDialogueOpen();
  }

  public closeDialogue(): void {
    this.dialogueBox.classList.remove('visible');
  }

  public showDialogue(text: string, buttons: Array<{ label: string; primary?: boolean; onClick: () => void }> = []): void {
    this.dialogueTextEl.textContent = text;
    this.dialogueActionsEl.innerHTML = '';
    for (const b of buttons) {
      const el = document.createElement('button');
      el.className = b.primary ? 'fr-cmd-btn primary' : 'fr-cmd-btn';
      el.textContent = b.label;
      el.addEventListener('click', b.onClick);
      this.dialogueActionsEl.appendChild(el);
    }
    if (buttons.length === 0) {
      const okBtn = document.createElement('button');
      okBtn.className = 'fr-cmd-btn primary';
      okBtn.textContent = 'CLOSE';
      okBtn.addEventListener('click', () => this.closeDialogue());
      this.dialogueActionsEl.appendChild(okBtn);
    }
    this.dialogueBox.classList.add('visible');
  }

  public interactDoor(bldg: BuildingSpec): void {
    if (bldg.kind === 'pokecenter') {
      this.showDialogue(`Welcome to ${bldg.name}! Shall we restore your team to full HP?`, [
        {
          label: 'HEAL TEAM',
          primary: true,
          onClick: () => {
            this.party.forEach((m) => {
              m.hp = m.maxHp;
              m.status = 'ok';
              m.moves.forEach((mv) => {
                mv.pp = mv.maxPp;
              });
            });
            this.closeDialogue();
            this.callbacks.onToast('Team restored to full HP, PP & status cured!', 2400);
          },
        },
        { label: 'CANCEL', onClick: () => this.closeDialogue() },
      ]);
      return;
    }

    if (bldg.kind === 'pokemart') {
      this.showDialogue(`Welcome to ${bldg.name}! Claim campus event supplies?`, [
        {
          label: 'RESTOCK +3',
          primary: true,
          onClick: () => {
            this.bag.capsules.poke_ball += 2;
            this.bag.items.potion += 1;
            this.closeDialogue();
            this.callbacks.onToast('Received +2 Poké Balls & +1 Potion!', 2400);
          },
        },
        { label: 'LEAVE', onClick: () => this.closeDialogue() },
      ]);
      return;
    }

    if (bldg.kind.includes('gym')) {
      this.showDialogue(`${bldg.name} — Campus Gym Arena! Ready to spar with the Gym Challenger?`, [
        {
          label: 'BATTLE TEST',
          primary: true,
          onClick: () => {
            this.closeDialogue();
            this.startWildEncounter('pikachu', 9);
          },
        },
        { label: 'CLOSE', onClick: () => this.closeDialogue() },
      ]);
      return;
    }

    this.showDialogue(`${bldg.name} — Residential Doorway (${bldg.doorRow}, ${bldg.doorCol}).`);
  }

  public openBag(fromBattle: boolean): void {
    this.closeDialogue();
    this.bagOpenedFromBattle = fromBattle;
    this.pendingItemSlug = null;
    this.partyReturnToBag = false;
    this.forcedBattleSwitch = false;
    this.bagPocket = fromBattle ? 'balls' : 'items';
    this.selectedBagSlug = fromBattle ? 'poke_ball' : 'potion';
    this.activeModal = 'bag';
    this.modalOverlay.classList.add('visible');
    this.renderModal();
  }

  public openPartyScreen(context: PartyContext, opts?: { itemSlug?: string; returnToBag?: boolean; forced?: boolean }): void {
    this.closeDialogue();
    this.partyContext = context;
    this.pendingItemSlug = opts?.itemSlug ?? null;
    this.partyReturnToBag = Boolean(opts?.returnToBag);
    this.forcedBattleSwitch = Boolean(opts?.forced);
    this.activeModal = 'party';
    this.modalOverlay.classList.add('visible');
    this.renderModal();
  }

  public setTrainerProfile(profile: TrainerProfile, baked?: BakedCharacterOutput | null, updateStarter = false): void {
    this.trainerProfile = structuredClone(profile);
    if (baked) {
      this.bakedCardDataUrl = baked.cardDataUrl;
    }
    if (updateStarter && this.party.length > 0) {
      const targetStarter: StarterSlug = profile.starterSpecies;
      if (this.party[0].species !== targetStarter) {
        const existingIdx = this.party.findIndex((m) => m.species === targetStarter);
        if (existingIdx > 0) {
          const picked = this.party[existingIdx];
          this.party[existingIdx] = this.party[0];
          this.party[0] = picked;
        } else {
          this.party[0] = this.engine.createMon(targetStarter, 5);
        }
      }
    }
    if (this.activeModal === 'trainer') {
      this.renderModal();
    }
  }

  public openModal(kind: 'party' | 'bag' | 'trainer'): void {
    if (kind === 'bag') {
      this.openBag(false);
      return;
    }
    if (kind === 'party') {
      this.openPartyScreen('overworld');
      return;
    }
    this.closeDialogue();
    this.pendingItemSlug = null;
    this.partyReturnToBag = false;
    this.forcedBattleSwitch = false;
    this.activeModal = kind;
    this.modalOverlay.classList.add('visible');
    this.renderModal();
  }

  public closeModal(): void {
    this.activeModal = null;
    this.pendingItemSlug = null;
    this.partyReturnToBag = false;
    this.forcedBattleSwitch = false;
    this.modalWindow.className = 'fr-modal-window';
    this.modalOverlay.classList.remove('visible');
  }

  private getPocketEntries(pocket: BagPocket): Array<{ slug: string; name: string; count: number; desc: string; icon: string; kind: BagPocket }> {
    const dbItems = this.engine.db.items ?? {};
    if (pocket === 'items') {
      const slugs: Array<keyof BagInventory['items']> = ['potion', 'soda_pop', 'full_restore', 'revive'];
      return slugs.map((slug) => {
        const rec = dbItems[slug];
        const fallbackDesc =
          slug === 'potion'
            ? 'Restores 20 HP to one Pokémon.'
            : slug === 'soda_pop'
              ? 'Restores 60 HP to one Pokémon.'
              : slug === 'full_restore'
                ? 'Restores full HP and cures any status.'
                : 'Revives a fainted Pokémon to half HP.';
        return {
          slug,
          name: rec?.name ?? slug.replace('_', ' ').toUpperCase(),
          count: this.bag.items[slug],
          desc: rec?.description || fallbackDesc,
          icon: `/assets/ui/items/${slug}.png`,
          kind: 'items',
        };
      });
    }
    if (pocket === 'balls') {
      const slugs: Array<keyof BagInventory['capsules']> = ['poke_ball', 'great_ball', 'ultra_ball', 'master_ball'];
      return slugs.map((slug) => {
        const rec = dbItems[slug];
        return {
          slug,
          name: rec?.name ?? slug.replace('_', ' ').toUpperCase(),
          count: this.bag.capsules[slug],
          desc: rec?.description || 'A device used for catching wild Pokémon.',
          icon: `/assets/ui/items/${slug}.png`,
          kind: 'balls',
        };
      });
    }
    return this.bag.keyItems.map((slug) => {
      const rec = dbItems[slug];
      return {
        slug,
        name: rec?.name ?? slug.replace('_', ' ').toUpperCase(),
        count: 1,
        desc: rec?.description || 'A handy explorer tool for campus routes.',
        icon: rec?.hasIcon ? `/assets/ui/items/${slug}.png` : '/assets/ui/items/bag_male.png',
        kind: 'key',
      };
    });
  }

  private renderModal(): void {
    this.modalWindow.className = `fr-modal-window fr-modal-${this.activeModal ?? 'default'}`;

    if (this.activeModal === 'party') {
      const isItemUse = this.partyContext === 'bag-item' && this.pendingItemSlug;
      const isBattleSwitch = this.partyContext === 'battle-switch';
      const pendingRec = isItemUse ? this.engine.db.items?.[this.pendingItemSlug!] : undefined;
      const pendingName = pendingRec?.name ?? this.pendingItemSlug?.replace('_', ' ').toUpperCase() ?? 'ITEM';
      const promptText = isItemUse
        ? `Use ${pendingName} on which POKéMON?`
        : isBattleSwitch
          ? 'Choose a POKéMON to send out.'
          : 'Choose a POKéMON. · Tap to make LEAD.';

      this.modalBody.innerHTML = `
        <div class="fr-party-screen">
          <div class="fr-party-header">
            <span>POKéMON PARTY (${this.party.length}/6)</span>
            ${this.forcedBattleSwitch ? '' : '<button class="fr-pill-btn-mini" id="fr-modal-close">CLOSE [B]</button>'}
          </div>
          <div class="fr-party-list v2">
            ${this.party
              .map((m, idx) => {
                const hpPct = Math.max(0, Math.min(100, Math.round((m.hp / m.maxHp) * 100)));
                const hpCls = m.hp <= 0 ? 'red' : hpPct < 25 ? 'red' : hpPct < 55 ? 'yellow' : 'green';
                const isLead = idx === 0;
                const slotBg =
                  m.hp <= 0
                    ? '/assets/ui/v2/ui_party_slot_fainted.png'
                    : isLead
                      ? '/assets/ui/v2/ui_party_slot_lead.png'
                      : '/assets/ui/v2/ui_party_slot_normal.png';
                const genderIcon = m.gender === '-' ? '' : m.gender === 'M' ? '♂' : '♀';
                const iconCadence =
                  m.hp <= 0 ? 'still' : hpPct > 50 ? 'fast' : hpPct > 25 ? 'medium-fast' : hpPct > 12 ? 'medium-slow' : 'slow';
                return `
                  <div class="fr-party-card v2 ${isLead ? 'lead' : ''} ${m.hp <= 0 ? 'fainted' : ''}" data-party-idx="${idx}" style="background-image:url('${slotBg}')">
                    <span class="fr-party-icon-window ${iconCadence}" aria-hidden="true"><img class="fr-party-mon-icon" src="/assets/ui/pokemon/${m.species}_icon_sheet.png" alt="" /></span>
                    <div class="fr-party-meta v2">
                      <div class="fr-party-row1">
                        <span class="fr-party-name">${m.name}</span>
                        <span class="fr-party-lvl">Lv${m.level} ${genderIcon}</span>
                        ${m.status !== 'ok' ? `<img class="fr-status-pill" src="/assets/ui/ui_status_${m.status}.png" alt="${m.status}" />` : ''}
                        ${isLead ? '<span class="fr-lead-tag">LEAD</span>' : ''}
                      </div>
                      <div class="fr-party-row2 v2">
                        <div class="fr-bar-track v2"><div class="fr-bar-fill ${hpCls}" style="width:${hpPct}%"></div></div>
                        <span class="fr-hp-num">${m.hp}/${m.maxHp}</span>
                      </div>
                    </div>
                  </div>
                `;
              })
              .join('')}
          </div>
          <div class="fr-party-footer">
            <div class="fr-party-prompt">${promptText}</div>
            ${
              this.forcedBattleSwitch
                ? ''
                : `<button class="fr-party-cancel" id="fr-party-cancel">${isItemUse ? 'BACK' : 'CANCEL'}</button>`
            }
          </div>
        </div>
      `;

      const returnOrClose = () => {
        if (this.partyContext === 'bag-item' || this.partyReturnToBag) {
          this.activeModal = 'bag';
          this.pendingItemSlug = null;
          this.partyReturnToBag = false;
          this.renderModal();
        } else {
          this.closeModal();
        }
      };

      this.modalBody.querySelector('#fr-modal-close')?.addEventListener('click', returnOrClose);
      this.modalBody.querySelector('#fr-party-cancel')?.addEventListener('click', returnOrClose);

      this.modalBody.querySelectorAll<HTMLElement>('.fr-party-card').forEach((card) => {
        card.addEventListener('click', () => {
          const i = Number(card.dataset.partyIdx);
          const picked = this.party[i];
          if (!picked) return;

          // Mode 1: Apply Bag item to chosen party member
          if (this.partyContext === 'bag-item' && this.pendingItemSlug) {
            const slug = this.pendingItemSlug as keyof BagInventory['items'];
            if ((this.bag.items[slug] ?? 0) <= 0) {
              this.callbacks.onToast('Out of that item!');
              return;
            }
            const res = this.engine.applyItemToMon(picked, slug);
            if (!res.used) {
              this.callbacks.onToast(res.message);
              return;
            }
            this.bag.items[slug] -= 1;
            this.callbacks.onToast(res.message);

            if (this.bagOpenedFromBattle && this.battleEnemy) {
              this.closeModal();
              this.battleMessage = res.message;
              this.battleMode = 'busy';
              this.renderBattle();
              window.setTimeout(() => this.enemyCounterTurn(), 650);
            } else {
              // Re-open the Bag interface immediately after using the item in overworld
              this.activeModal = 'bag';
              this.pendingItemSlug = null;
              this.partyReturnToBag = false;
              this.renderModal();
            }
            return;
          }

          // Mode 2: Switch active lead in battle
          if (this.partyContext === 'battle-switch' && this.battleEnemy) {
            if (picked.hp <= 0) {
              this.callbacks.onToast(`${picked.name} has no energy left!`);
              return;
            }
            if (i === 0) {
              this.callbacks.onToast(`${picked.name} is already out!`);
              return;
            }
            const wasForced = this.forcedBattleSwitch;
            this.party.splice(i, 1);
            this.party.unshift(picked);
            picked.statStages = defaultStatStages();
            this.closeModal();
            this.battleMessage = `Go! ${picked.name}!`;
            if (wasForced) {
              this.battleMode = 'root';
              this.renderBattle();
            } else {
              this.battleMode = 'busy';
              this.renderBattle();
              window.setTimeout(() => this.enemyCounterTurn(), 650);
            }
            return;
          }

          // Mode 3: Overworld lead reorder
          if (i > 0) {
            this.party.splice(i, 1);
            this.party.unshift(picked);
            this.callbacks.onToast(`${picked.name} set as Lead Creature!`, 1800);
            this.renderModal();
          }
        });
      });
      return;
    }

    if (this.activeModal === 'bag') {
      const entries = this.getPocketEntries(this.bagPocket);
      if (!entries.some((e) => e.slug === this.selectedBagSlug)) {
        this.selectedBagSlug = entries[0]?.slug ?? '';
      }
      const activeEntry = entries.find((e) => e.slug === this.selectedBagSlug) ?? entries[0];
      const pocketImg = `/assets/ui/v2/ui_bag_pocket_${this.bagPocket}.png`;
      const canUseInContext =
        activeEntry &&
        activeEntry.count > 0 &&
        (activeEntry.kind === 'items' || (activeEntry.kind === 'balls' && this.bagOpenedFromBattle));
      const useLabel =
        activeEntry?.kind === 'balls'
          ? this.bagOpenedFromBattle
            ? 'THROW'
            : 'BATTLE ONLY'
          : activeEntry?.kind === 'key'
            ? 'CHECK'
            : 'USE';

      this.modalBody.innerHTML = `
        <div class="fr-bag-shell">
          <div class="fr-bag-topframe">
            <div class="fr-bag-header">
              <span>ADVENTURE BAG</span>
              <button class="fr-pill-btn-mini" id="fr-modal-close">CLOSE [B]</button>
            </div>
            <div class="fr-bag-columns">
              <div class="fr-bag-sidebar">
                <img class="fr-bag-backpack" src="${pocketImg}" alt="Bag" />
                <div class="fr-bag-tabs">
                  <button class="fr-bag-tab ${this.bagPocket === 'items' ? 'active' : ''}" data-pocket="items">ITEMS</button>
                  <button class="fr-bag-tab ${this.bagPocket === 'balls' ? 'active' : ''}" data-pocket="balls">POKé BALLS</button>
                  <button class="fr-bag-tab ${this.bagPocket === 'key' ? 'active' : ''}" data-pocket="key">KEY ITEMS</button>
                </div>
                <div class="fr-bag-dots" aria-hidden="true">
                  <span class="${this.bagPocket === 'items' ? 'active' : ''}"></span>
                  <span class="${this.bagPocket === 'balls' ? 'active' : ''}"></span>
                  <span class="${this.bagPocket === 'key' ? 'active' : ''}"></span>
                </div>
              </div>
              <div class="fr-bag-list">
                ${entries
                  .map(
                    (item) => `
                  <button class="fr-bag-row ${item.slug === activeEntry?.slug ? 'selected' : ''} ${item.count <= 0 ? 'empty' : ''}" data-bag-slug="${item.slug}">
                    <span class="fr-bag-row-left">
                      <img src="${item.icon}" alt="" />
                      <span>${item.name}</span>
                    </span>
                    <span class="fr-bag-qty">${item.kind === 'key' ? 'KEY' : `x${item.count}`}</span>
                  </button>
                `
                  )
                  .join('')}
              </div>
            </div>
          </div>
          <div class="fr-bag-footer">
            <div class="fr-bag-footer-icon">
              ${activeEntry ? `<img src="${activeEntry.icon}" alt="" />` : ''}
            </div>
            <div class="fr-bag-footer-text">${activeEntry?.desc ?? 'Choose an item from your Adventure Bag.'}</div>
            <div class="fr-bag-footer-actions">
              <button class="fr-cmd-btn primary" id="fr-bag-use-selected" ${canUseInContext || activeEntry?.kind === 'key' ? '' : 'disabled'}>${useLabel}</button>
            </div>
          </div>
        </div>
      `;

      this.modalBody.querySelector('#fr-modal-close')!.addEventListener('click', () => this.closeModal());

      this.modalBody.querySelectorAll<HTMLButtonElement>('[data-pocket]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.bagPocket = btn.dataset.pocket as BagPocket;
          const first = this.getPocketEntries(this.bagPocket)[0];
          this.selectedBagSlug = first?.slug ?? '';
          this.renderModal();
        });
      });

      const triggerSelectedItem = (slug: string) => {
        const entry = entries.find((e) => e.slug === slug);
        if (!entry) return;
        if (entry.kind === 'key') {
          this.callbacks.onToast(`${entry.name}: ${entry.desc}`, 2400);
          return;
        }
        if (entry.count <= 0) {
          this.callbacks.onToast(`Out of ${entry.name}!`);
          return;
        }
        if (entry.kind === 'balls') {
          if (!this.bagOpenedFromBattle || !this.battleEnemy) {
            this.callbacks.onToast('Save Capture Balls for wild encounters!');
            return;
          }
          this.throwBallInBattle(entry.slug as keyof BagInventory['capsules']);
          return;
        }
        // Healing / status / revive item -> open Party Selection interface
        this.openPartyScreen('bag-item', { itemSlug: entry.slug, returnToBag: !this.bagOpenedFromBattle });
      };

      this.modalBody.querySelectorAll<HTMLButtonElement>('[data-bag-slug]').forEach((row) => {
        row.addEventListener('click', () => {
          const slug = row.dataset.bagSlug ?? '';
          if (this.selectedBagSlug === slug) {
            triggerSelectedItem(slug);
          } else {
            this.selectedBagSlug = slug;
            this.renderModal();
          }
        });
      });

      this.modalBody.querySelector('#fr-bag-use-selected')?.addEventListener('click', () => {
        if (activeEntry) triggerSelectedItem(activeEntry.slug);
      });
      return;
    }

    if (this.activeModal === 'trainer') {
      const earnedCount = this.badges.filter((b) => b.earned).length;
      const preset = ARCHETYPE_PRESETS[this.trainerProfile.archetype] ?? ARCHETYPE_PRESETS.ace;
      const cardImgSrc = this.bakedCardDataUrl ?? preset.cardUrl;
      this.modalBody.innerHTML = `
        <div class="fr-trainer-card-shell">
          <div class="fr-trainer-head">
            <span>TRAINER CARD</span>
            <div class="fr-trainer-head-btns">
              <button class="fr-pill-btn-mini" id="fr-open-customizer">STYLE ✎</button>
              <button class="fr-pill-btn-mini" id="fr-modal-close">CLOSE [B]</button>
            </div>
          </div>
          <div class="fr-trainer-body">
            <div class="fr-trainer-left">
              <div class="fr-trainer-idno">IDNo. ${this.trainerProfile.trainerIdNo}</div>
              <div class="fr-trainer-row"><span>NAME: ${this.trainerProfile.name}</span><strong>${this.trainerProfile.title}</strong></div>
              <div class="fr-trainer-row"><span>CAUGHT:</span><strong>${this.creaturesCaught} SPECIES</strong></div>
              <div class="fr-trainer-row"><span>STEPS:</span><strong>${this.stepsWalked}</strong></div>
              <div class="fr-trainer-row"><span>BADGES:</span><strong>${earnedCount} / 8</strong></div>
            </div>
            <div class="fr-trainer-portrait">
              <img src="${cardImgSrc}" alt="Trainer ${this.trainerProfile.name}" style="image-rendering:pixelated;" />
            </div>
          </div>
          <div class="fr-badges-title">CAMPUS GYM BADGES</div>
          <div class="fr-badges-grid v2">
            ${this.badges
              .map(
                (b) => `
              <div class="fr-badge-cell v2 ${b.earned ? 'earned' : 'locked'}" title="${b.name} (${b.zone})">
                <img src="/assets/ui/ui_badge_${b.id}.png" alt="${b.name}" />
                <span>${b.name.split(' ')[0]}</span>
              </div>
            `
              )
              .join('')}
          </div>
        </div>
      `;
      this.modalBody.querySelector('#fr-open-customizer')?.addEventListener('click', () => {
        this.closeModal();
        this.callbacks.onOpenCustomizer?.();
      });
      this.modalBody.querySelector('#fr-modal-close')!.addEventListener('click', () => this.closeModal());
    }
  }

  private throwBallInBattle(capType: keyof BagInventory['capsules']): void {
    if (!this.battleEnemy || this.bag.capsules[capType] <= 0) {
      this.callbacks.onToast('Out of those Balls!');
      return;
    }
    const alreadyOwned = this.party.some((m) => m.species === this.battleEnemy!.species);
    this.bag.capsules[capType] -= 1;
    this.closeModal();

    const attempt = this.engine.calculateCatchAttempt(this.battleEnemy, capType, {
      turnCount: this.battleTurn,
      alreadyOwned,
    });

    if (attempt.caught) {
      this.creaturesCaught += 1;
      if (this.party.length < 6) {
        this.party.push({ ...this.battleEnemy, statStages: defaultStatStages() });
      }
      const caughtName = this.battleEnemy.name;
      this.activeBallSlug = capType;
      this.battleMessage = `You tossed a ${capType.replace('_', ' ')}!`;
      this.battleMode = 'busy';
      this.renderBattle();
      this.playBattleSpriteAnimation('enemy', 'captured', 900);
      window.setTimeout(() => {
        this.activeBallSlug = null;
        this.endBattle(`Gotcha! ${caughtName} was caught!`);
      }, 900);
    } else {
      const shakeMsg =
        attempt.shakes === 0
          ? 'Oh no! The wild creature broke free!'
          : attempt.shakes === 1
            ? 'Aww! It appeared to be caught!'
            : 'Gah! It was so close, too!';
      this.battleMessage = shakeMsg;
      this.battleMode = 'busy';
      this.renderBattle();
      window.setTimeout(() => this.enemyCounterTurn(), 650);
    }
  }

  public startWildEncounter(forcedSpecies?: string, forcedLevel?: number): void {
    if (this.battleEnemy) return;
    this.closeModal();
    this.closeDialogue();

    const wildZones = ['MAP_ROUTE1', 'MAP_ROUTE2', 'MAP_VIRIDIAN_FOREST', 'MAP_ROUTE22'];
    const pickedZone = wildZones[Math.floor(Math.random() * wildZones.length)];
    const enemy = forcedSpecies
      ? this.engine.createMon(forcedSpecies, forcedLevel ?? 5)
      : this.engine.rollWildEncounter(pickedZone);

    this.party.forEach((m) => {
      m.statStages = defaultStatStages();
    });
    this.battleEnemy = enemy;
    this.battleTurn = 1;
    this.battleMode = 'root';
    this.selectedMoveIdx = 0;
    const typeLabel =
      enemy.types[0] === enemy.types[1]
        ? this.engine.getTypeName(enemy.types[0])
        : `${this.engine.getTypeName(enemy.types[0])}/${this.engine.getTypeName(enemy.types[1])}`;
    this.battleMessage = `A wild ${enemy.name} (${typeLabel}) appeared!`;
    this.activeParticleTag = null;
    this.activeBallSlug = null;
    this.battleOverlay.classList.add('visible');
    this.callbacks.onBattleStateChanged(true);
    this.renderBattle();
    this.playBattleSpriteAnimation('enemy', 'enter', 900);
    this.playBattleSpriteAnimation('player', 'enter', 900);
    this.engine.playCry(enemy.species);
  }

  private endBattle(msg?: string): void {
    this.closeModal();
    this.battleEnemy = null;
    this.battleOverlay.classList.remove('visible');
    this.callbacks.onBattleStateChanged(false);
    if (msg) this.callbacks.onToast(msg, 2600);
  }

  private getActiveLead(): MonInstance {
    return this.party.find((m) => m.hp > 0) ?? this.party[0];
  }

  private playBattleSpriteAnimation(
    side: 'player' | 'enemy',
    animation: 'enter' | 'lunge' | 'hit' | 'faint' | 'captured',
    durationMs = 650
  ): void {
    const sprite = this.battleOverlay.querySelector<HTMLElement>(`.fr-mon-${side}-spot .fr-mon-sprite`);
    if (!sprite) return;
    const className = `fr-anim-${animation}`;
    sprite.classList.remove(className);
    void sprite.offsetWidth;
    sprite.classList.add(className);
    window.setTimeout(() => sprite.classList.remove(className), durationMs);
  }

  private showMoveParticle(moveId: number): void {
    const { hint } = this.engine.getMoveAnim(moveId);
    const tag = hint?.tags[0];
    if (!tag || !this.engine.db.particles?.[tag]) return;
    this.activeParticleTag = tag;
    this.renderBattle();
    window.setTimeout(() => {
      this.battleOverlay.querySelector('.fr-battle-particle')?.remove();
      if (this.activeParticleTag === tag) this.activeParticleTag = null;
    }, 850);
  }

  private enemyCounterTurn(): void {
    const enemy = this.battleEnemy;
    const playerMon = this.getActiveLead();
    if (!enemy || enemy.hp <= 0) return;

    this.battleTurn += 1;
    const move = enemy.moves[Math.floor(Math.random() * enemy.moves.length)];
    const res = this.engine.calculateMoveOutcome(enemy, playerMon, move);

    if (res.missed) {
      this.battleMessage = `Wild ${enemy.name} used ${move.name}, but it missed!`;
      this.battleMode = 'root';
    } else if (res.statChangeNote) {
      if (res.statusApplied && playerMon.status === 'ok') playerMon.status = res.statusApplied;
      this.battleMessage = `Wild ${res.statChangeNote}`;
      this.battleMode = 'root';
    } else if (res.effectiveness === 0) {
      this.battleMessage = `Wild ${enemy.name} used ${move.name}! It doesn't affect ${playerMon.name}...`;
      this.battleMode = 'root';
    } else {
      playerMon.hp = Math.max(0, playerMon.hp - res.damage);
      if (res.statusApplied && playerMon.status === 'ok' && playerMon.hp > 0) {
        playerMon.status = res.statusApplied;
      }
      if (playerMon.hp === 0) {
        playerMon.status = 'fnt';
        this.battleMessage = `Wild ${enemy.name} used ${move.name}! ${playerMon.name} fainted!`;
        const hasAlive = this.party.some((m) => m.hp > 0);
        if (!hasAlive) {
          this.renderBattle();
          window.setTimeout(() => {
            this.party.forEach((m) => {
              m.hp = m.maxHp;
              m.status = 'ok';
            });
            this.endBattle('All creatures fainted! Rushed back to PokéCenter!');
          }, 1100);
          return;
        }
        this.battleMode = 'root';
        this.renderBattle();
        this.openPartyScreen('battle-switch', { forced: true });
        return;
      } else {
        const effNote =
          res.effectiveness >= 2 ? " It's super effective!" : res.effectiveness < 1 ? ' Not very effective...' : '';
        const critNote = res.isCrit ? ' A critical hit!' : '';
        this.battleMessage = `Wild ${enemy.name} used ${move.name} (-${res.damage} HP)!${critNote}${effNote}`;
        this.battleMode = 'root';
      }
    }
    this.renderBattle();
    if (res.damage > 0 && playerMon.hp > 0) this.playBattleSpriteAnimation('player', 'hit');
    if (!res.missed) this.playBattleSpriteAnimation('enemy', 'lunge');
  }

  private renderBattle(): void {
    const enemy = this.battleEnemy;
    if (!enemy) return;
    const lead = this.getActiveLead();
    const previousEnemyHpWidth = this.battleOverlay.querySelector<HTMLElement>('.fr-hb-enemy .fr-bar-fill')?.style.width;
    const previousPlayerHpWidth = this.battleOverlay.querySelector<HTMLElement>('.fr-hb-player .fr-bar-fill')?.style.width;
    const previousExpWidth = this.battleOverlay.querySelector<HTMLElement>('.fr-hb-exp-fill')?.style.width;

    const ePct = Math.max(0, Math.min(100, Math.round((enemy.hp / enemy.maxHp) * 100)));
    const pPct = Math.max(0, Math.min(100, Math.round((lead.hp / lead.maxHp) * 100)));
    const leadExpPct = this.engine.getExpProgressPct(lead);
    const eCls = ePct < 25 ? 'red' : ePct < 55 ? 'yellow' : 'green';
    const pCls = pPct < 25 ? 'red' : pPct < 55 ? 'yellow' : 'green';
    const alreadyOwned = this.party.some((m) => m.species === enemy.species);
    const enemySpecies = this.engine.getSpecies(enemy.species);
    const leadSpecies = this.engine.getSpecies(lead.species);
    const particle = this.activeParticleTag ? this.engine.db.particles?.[this.activeParticleTag] : undefined;

    const activeMove = lead.moves[this.selectedMoveIdx] ?? lead.moves[0];

    let bottomHtml = '';
    if (this.battleMode === 'fight') {
      bottomHtml = `
        <div class="fr-battle-bottom v2 fight-split">
          <div class="fr-battle-moves-box">
            <div class="fr-battle-cmd-grid fight">
              ${lead.moves
                .map(
                  (mv, i) =>
                    `<button class="fr-battle-choice ${i === this.selectedMoveIdx ? 'focused' : ''}" data-move="${i}" title="${mv.typeName} · PWR ${mv.power} · PP ${mv.pp}/${mv.maxPp}"><img src="/assets/ui/ui_widget_arrow_right.png" alt="" />${mv.name}</button>`
                )
                .join('')}
              <button class="fr-battle-choice" data-cmd="back">BACK</button>
            </div>
          </div>
          <div class="fr-battle-move-info">
            <div class="fr-move-info-row"><span>PP</span><strong>${activeMove ? `${activeMove.pp}/${activeMove.maxPp}` : '--'}</strong></div>
            <div class="fr-move-info-row"><span>TYPE/${activeMove ? activeMove.typeName.toUpperCase() : '---'}</span></div>
          </div>
        </div>
      `;
    } else {
      bottomHtml = `
        <div class="fr-battle-bottom v2">
          <div class="fr-battle-msg-box">
            <div class="fr-battle-msg">${this.battleMessage}</div>
          </div>
          <div class="fr-battle-cmds">
            <div class="fr-battle-cmd-grid">
              <button class="fr-battle-choice" data-cmd="fight"><img src="/assets/ui/ui_widget_arrow_right.png" alt="" />FIGHT</button>
              <button class="fr-battle-choice" data-cmd="bag"><img src="/assets/ui/ui_widget_arrow_right.png" alt="" />BAG</button>
              <button class="fr-battle-choice" data-cmd="party"><img src="/assets/ui/ui_widget_arrow_right.png" alt="" />POKéMON</button>
              <button class="fr-battle-choice" data-cmd="run"><img src="/assets/ui/ui_widget_arrow_right.png" alt="" />RUN</button>
            </div>
          </div>
        </div>
      `;
    }

    this.battleOverlay.innerHTML = `
      <div class="fr-battle-stage v2">
        <div class="fr-battle-arena v2">
          ${this.activeBallSlug ? `<div class="fr-battle-ball" style="--ball-sheet:url('/assets/ui/balls/${this.activeBallSlug}_sheet.png')" aria-hidden="true"></div>` : ''}
          ${this.activeParticleTag && particle ? `<div class="fr-battle-particle" style="--particle-sheet:url('/assets/ui/particles/${this.activeParticleTag}.png');--particle-width:${particle.frameW}px;--particle-height:${particle.frameH}px;--particle-sheet-height:${particle.h}px;--particle-frames:${particle.frames}" aria-hidden="true"></div>` : ''}
          <div class="fr-hb-enemy v2">
            <div class="fr-hb-top">
              <span>${enemy.name}</span>
              <span>Lv${enemy.level}</span>
            </div>
            <div class="fr-hb-bar-row">
              ${alreadyOwned ? '<img class="fr-caught-ind" src="/assets/ui/ui_hpstate_caught_ball.png" alt="Caught" />' : ''}
              <div class="fr-bar-track battle"><div class="fr-bar-fill ${eCls}" style="width:${ePct}%"></div></div>
            </div>
          </div>

          <div class="fr-mon-enemy-spot">
            <img class="fr-grass-pad-img enemy" src="/assets/ui/v2/ui_battle_pad_enemy.png" alt="" />
            <img class="fr-mon-sprite" src="${this.engine.getSpriteUrl(enemy.species, 'front', enemy.isShiny)}" style="--sprite-offset-y:${enemySpecies?.frontYOffset ?? 0}px;--sprite-elevation:${enemySpecies?.elevation ?? 0}px" alt="${enemy.name}" />
          </div>

          <div class="fr-mon-player-spot">
            <img class="fr-grass-pad-img player" src="/assets/ui/v2/ui_battle_pad_player.png" alt="" />
            <img class="fr-mon-sprite" src="${this.engine.getSpriteUrl(lead.species, 'back', lead.isShiny)}" style="--sprite-offset-y:${leadSpecies?.backYOffset ?? 0}px;--sprite-elevation:0px" alt="${lead.name}" />
          </div>

          <div class="fr-hb-player v2">
            <div class="fr-hb-top">
              <span>${lead.name}</span>
              <span>Lv${lead.level}</span>
            </div>
            <div class="fr-hb-bar-row">
              ${lead.status !== 'ok' ? `<img class="fr-status-pill" src="/assets/ui/ui_status_${lead.status}.png" alt="${lead.status}" />` : ''}
              <div class="fr-bar-track battle"><div class="fr-bar-fill ${pCls}" style="width:${pPct}%"></div></div>
            </div>
            <div class="fr-hb-hp-line">${lead.hp}/${lead.maxHp}</div>
            <div class="fr-hb-exp-wrap"><div class="fr-hb-exp-fill" style="width:${leadExpPct}%"></div></div>
          </div>
        </div>
        ${bottomHtml}
      </div>
    `;

    const enemyHpBar = this.battleOverlay.querySelector<HTMLElement>('.fr-hb-enemy .fr-bar-fill');
    const playerHpBar = this.battleOverlay.querySelector<HTMLElement>('.fr-hb-player .fr-bar-fill');
    const expBar = this.battleOverlay.querySelector<HTMLElement>('.fr-hb-exp-fill');
    if (enemyHpBar && playerHpBar && expBar && previousEnemyHpWidth && previousPlayerHpWidth && previousExpWidth) {
      enemyHpBar.style.width = previousEnemyHpWidth;
      playerHpBar.style.width = previousPlayerHpWidth;
      expBar.style.width = previousExpWidth;
      void enemyHpBar.offsetWidth;
      window.requestAnimationFrame(() => {
        if (!enemyHpBar.isConnected || !playerHpBar.isConnected || !expBar.isConnected) return;
        enemyHpBar.style.width = `${ePct}%`;
        playerHpBar.style.width = `${pPct}%`;
        expBar.style.width = `${leadExpPct}%`;
      });
    }

    this.battleOverlay.querySelectorAll<HTMLButtonElement>('[data-cmd]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const cmd = btn.dataset.cmd;
        if (cmd === 'fight') {
          this.battleMode = 'fight';
          this.renderBattle();
        } else if (cmd === 'bag') {
          this.openBag(true);
        } else if (cmd === 'party') {
          this.openPartyScreen('battle-switch');
        } else if (cmd === 'back') {
          this.battleMode = 'root';
          this.battleMessage = `What will ${lead.name} do?`;
          this.renderBattle();
        } else if (cmd === 'run') {
          this.endBattle('Got away safely!');
        }
      });
    });

    this.battleOverlay.querySelectorAll<HTMLButtonElement>('[data-move]').forEach((btn) => {
      const idx = Number(btn.dataset.move);
      btn.addEventListener('mouseenter', () => {
        if (this.selectedMoveIdx !== idx) {
          this.selectedMoveIdx = idx;
          const infoEl = this.battleOverlay.querySelector('.fr-battle-move-info');
          const mv = lead.moves[idx];
          if (infoEl && mv) {
            infoEl.innerHTML = `
              <div class="fr-move-info-row"><span>PP</span><strong>${mv.pp}/${mv.maxPp}</strong></div>
              <div class="fr-move-info-row"><span>TYPE/${mv.typeName.toUpperCase()}</span></div>
            `;
          }
        }
      });
      btn.addEventListener('click', () => {
        this.selectedMoveIdx = idx;
        const mv = lead.moves[idx];
        if (!mv || !this.battleEnemy) return;
        if (mv.pp <= 0) {
          this.callbacks.onToast('No PP left for this move!');
          return;
        }
        mv.pp -= 1;

        const res = this.engine.calculateMoveOutcome(lead, this.battleEnemy, mv);
        if (res.missed) {
          this.battleMessage = `${lead.name} used ${mv.name}, but it missed!`;
          this.battleMode = 'busy';
          this.renderBattle();
          this.playBattleSpriteAnimation('player', 'lunge');
          window.setTimeout(() => this.enemyCounterTurn(), 650);
          return;
        }

        if (res.statChangeNote) {
          if (res.statusApplied && this.battleEnemy.status === 'ok') {
            this.battleEnemy.status = res.statusApplied;
          }
          this.battleMessage = res.statChangeNote;
          this.battleMode = 'busy';
          this.renderBattle();
          this.playBattleSpriteAnimation('player', 'lunge');
          window.setTimeout(() => this.enemyCounterTurn(), 650);
          return;
        }

        if (res.effectiveness === 0) {
          this.battleMessage = `${lead.name} used ${mv.name}! It doesn't affect wild ${this.battleEnemy.name}...`;
          this.battleMode = 'busy';
          this.renderBattle();
          this.playBattleSpriteAnimation('player', 'lunge');
          window.setTimeout(() => this.enemyCounterTurn(), 650);
          return;
        }

        this.battleEnemy.hp = Math.max(0, this.battleEnemy.hp - res.damage);
        if (res.statusApplied && this.battleEnemy.status === 'ok' && this.battleEnemy.hp > 0) {
          this.battleEnemy.status = res.statusApplied;
        }

        if (this.battleEnemy.hp === 0) {
          const defeatedName = this.battleEnemy.name;
          const prog = this.engine.awardVictoryExp(lead, this.battleEnemy);
          const extra: string[] = [`+${prog.expGain} EXP`];
          if (prog.leveledUp) extra.push(`Lv${lead.level}!`);
          if (prog.newMoves.length > 0) extra.push(`Learned ${prog.newMoves.join(', ')}!`);
          if (prog.evolvedFrom) extra.push(`${prog.evolvedFrom} evolved into ${lead.name}!`);
          this.battleMessage = `${this.battleEnemy.name} fainted!`;
          this.battleMode = 'busy';
          this.renderBattle();
          this.playBattleSpriteAnimation('enemy', 'faint', 600);
          window.setTimeout(() => this.endBattle(`${lead.name} defeated wild ${defeatedName} (${extra.join(' ')})!`), 600);
          return;
        }

        const eff =
          res.effectiveness >= 2 ? ' Super effective!' : res.effectiveness < 1 ? ' Not very effective...' : '';
        const crit = res.isCrit ? ' Critical hit!' : '';
        this.battleMessage = `${lead.name} used ${mv.name} (-${res.damage} HP)!${crit}${eff}`;
        this.battleMode = 'busy';
        this.renderBattle();
        this.showMoveParticle(mv.moveId);
        this.playBattleSpriteAnimation('player', 'lunge');
        this.playBattleSpriteAnimation('enemy', 'hit');
        window.setTimeout(() => this.enemyCounterTurn(), 650);
      });
    });
  }
}
