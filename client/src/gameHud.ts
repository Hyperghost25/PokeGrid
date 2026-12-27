import { BattleSoundEngine } from './audio/soundEngine';
import { FireRedBgm } from './audio/fireredWasmAudio';
import { getUsableMoveIndices } from './core/battleAI';
import type { BattleVisualEvent } from './core/battleEvents';
import { isWildAllowedByRepel, WildEncounterRateTracker } from './core/overworld';
import { parseGameState, serializeGameState } from './core/persistence';
import { getExpForLevel, getExpProgressPct } from './core/stats';
import { FireRedEngine, type MonInstance } from './engine/fireredEngine';
import type { BakedCharacterOutput } from './spriteBaker';
import {
  ARCHETYPE_PRESETS,
  createDefaultProfile,
  type StarterSlug,
  type TrainerProfile,
} from './trainerProfile';
import type { BuildingSpec, Direction, NpcSpec } from './types';
import { PvpLinkClient } from './pvp/pvpClient';
import {
  applyPvpForcedSwitch,
  createPvpSession,
  resolvePvpTurn,
  type PvpAction,
  type PvpSessionState,
} from './pvp/pvpSession';
import { AnimationQueue, type Scheduler } from './presentation/animationQueue';
import { BattleStageRenderer } from './presentation/battleRenderer';
import { WasmBattleStage } from './presentation/wasmBattleStage';
import {
  BattleOutcome,
  FireRedWasmEngine,
  resolveItemId,
  resolveSpeciesId,
  resolveTrainerId,
} from './wasm/fireredWasmClient';
import {
  bagModalHtml,
  martModalHtml,
  partyModalHtml,
  pcBoxModalHtml,
  summaryModalHtml,
  trainerModalHtml,
  type SummaryPage,
} from './presentation/hudTemplates';
import { GameStore } from './core/gameStore';
import type { BagInventory, BadgeInfo } from './core/gameState';
import {
  getPocketEntries as buildPocketEntries,
  itemDisplayName,
  POKEMART_STOCK,
  type BagPocket,
  type BagEntry,
} from './core/inventory';
import { localStorageAdapter, type StorageAdapter } from './storage/browserStorage';

export type { BagInventory, BadgeInfo } from './core/gameState';

const SAVE_STORAGE_KEY = 'pokegrid_gamestate_v2';

const GYM_CHALLENGERS = [
  { slug: 'leader_brock', badgeId: 'stone' },
  { slug: 'leader_misty', badgeId: 'tide' },
  { slug: 'leader_lt_surge', badgeId: 'spark' },
  { slug: 'leader_erika', badgeId: 'leaf' },
  { slug: 'leader_koga', badgeId: 'gale' },
  { slug: 'leader_sabrina', badgeId: 'frost' },
  { slug: 'leader_blaine', badgeId: 'flame' },
  { slug: 'leader_giovanni', badgeId: 'crown' },
] as const;

export interface HudCallbacks {
  onToast: (msg: string, ms?: number) => void;
  onBattleStateChanged: (inBattle: boolean) => void;
  onOpenAdminFromCard?: () => void;
  onOpenCustomizer?: () => void;
}

type PartyContext = 'overworld' | 'bag-item' | 'battle-switch';
type ActiveModal = 'party' | 'bag' | 'trainer' | 'summary' | 'mart' | 'pc' | null;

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

  public readonly store: GameStore;
  private readonly sound = new BattleSoundEngine();
  private readonly animations: AnimationQueue;
  private readonly battleRenderer: BattleStageRenderer;
  private readonly storage: StorageAdapter;
  private readonly encounterTracker = new WildEncounterRateTracker();
  private wasInTallGrass = false;

  public get party(): MonInstance[] { return this.store.party; }
  public get bag(): BagInventory { return this.store.bag; }
  public get badges(): BadgeInfo[] { return this.store.badges; }
  public get stepsWalked(): number { return this.store.stepsWalked; }
  public get creaturesCaught(): number { return this.store.creaturesCaught; }
  public get trainerProfile(): TrainerProfile { return this.store.trainerProfile; }

  private get battleEnemy(): MonInstance | null { return this.store.battleEnemy; }
  private get battleMode(): 'root' | 'fight' | 'busy' { return this.store.battleMode; }
  private set battleMode(mode: 'root' | 'fight' | 'busy') { this.store.setBattleMode(mode); }
  private get battleMessage(): string { return this.store.battleMessage; }
  private set battleMessage(msg: string) { this.store.setBattleMessage(msg); }

  private bakedCardDataUrl: string | null = null;

  private activeModal: ActiveModal = null;
  private partyContext: PartyContext = 'overworld';
  private partyReturnToBag = false;
  private forcedBattleSwitch = false;
  private bagOpenedFromBattle = false;
  private bagPocket: BagPocket = 'items';
  private selectedBagSlug = 'potion';
  private pendingItemSlug: string | null = null;

  private selectedPartyIdx = 0;
  private summaryMonIdx = 0;
  private summaryPage: SummaryPage = 'info';
  private summaryMoveIdx = 0;
  private selectedMartSlug = 'poke_ball';

  private selectedMoveIdx = 0;
  private isAnimatingBattle = false;
  private activeTrainerBadgeId: string | null = null;
  private activeTrainerId: string | null = null;
  private activeTrainerRewardMoney = 0;
  private wasmEnginePromise: Promise<FireRedWasmEngine> | null = null;
  private wasmStage: WasmBattleStage | null = null;
  private wasmLoading = false;
  private wasmIsTrainerBattle = false;

  private get isBattleActive(): boolean {
    return Boolean(this.wasmLoading || this.wasmStage || this.battleEnemy);
  }

  constructor(
    rootContainer: HTMLElement,
    private readonly engine: FireRedEngine,
    private readonly callbacks: HudCallbacks,
    scheduler?: Scheduler,
    storage: StorageAdapter = localStorageAdapter
  ) {
    this.storage = storage;
    this.store = new GameStore(createDefaultProfile({ hasCompletedOnboarding: true }), engine.db, engine.rng);
    const saved = parseGameState(this.storage.getItem(SAVE_STORAGE_KEY));
    if (saved) {
      this.store.hydrate(saved);
    }

    this.animations = new AnimationQueue(scheduler);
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
        <button class="fr-icon-btn" id="fr-btn-pvp" title="Link Cable PVP Battle">
          <img src="/assets/ui/ui_badge_spark.png" alt="PVP" />
          <span>PVP</span>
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

    this.battleRenderer = new BattleStageRenderer(this.battleOverlay, engine.db, this.sound, scheduler, {
      onCommand: (cmd) => this.handleBattleCommand(cmd),
      onMoveClick: (idx) => void this.handleBattleMove(idx),
      onMoveHover: (idx) => {
        this.selectedMoveIdx = idx;
      },
    });
    void this.getWasmEngine().catch(() => {});
    if (typeof window !== 'undefined') {
      window.addEventListener('pointerdown', () => this.sound.unlock(), { once: true, capture: true });
      window.addEventListener('keydown', () => this.sound.unlock(), { once: true, capture: true });
    }

    this.layer.querySelector('#fr-btn-party')!.addEventListener('click', () => {
      this.sound.playSfx('ui_confirm');
      this.openModal('party');
    });
    this.layer.querySelector('#fr-btn-bag')!.addEventListener('click', () => {
      this.sound.playSfx('ui_confirm');
      this.openBag(false);
    });
    this.layer.querySelector('#fr-btn-trainer')!.addEventListener('click', () => {
      this.sound.playSfx('ui_confirm');
      this.openModal('trainer');
    });
    this.layer.querySelector('#fr-btn-pvp')!.addEventListener('click', () => {
      this.sound.playSfx('ui_confirm');
      this.openPvpLobby();
    });
    this.modalOverlay.addEventListener('click', (e) => {
      if (e.target === this.modalOverlay && !this.forcedBattleSwitch) {
        this.closeModal();
      }
    });
  }

  private saveProgress(): void {
    this.storage.setItem(SAVE_STORAGE_KEY, serializeGameState(this.store.state));
  }

  public openPvpLobby(): void {
    if (this.isBattleActive) return;
    this.activeModal = null;
    this.modalWindow.className = 'fr-modal-window';
    this.modalOverlay.classList.add('visible');

    let activeLink: PvpLinkClient | null = null;
    const closeLobby = () => {
      activeLink?.leave();
      activeLink = null;
      this.closeModal();
    };

    const partyPills = this.party
      .map((m) => `<span class="pg-pvp-mon-chip">${m.name} Lv${m.level}</span>`)
      .join('');

    this.modalBody.innerHTML = `
      <div class="pg-pvp-lobby">
        <div class="pg-pvp-head">
          <strong>LINK CABLE PVP ARENA</strong>
          <button type="button" class="fr-cmd-btn" id="pg-pvp-close">CLOSE</button>
        </div>
        <div class="pg-pvp-sub">Challenge a friend on another tab or LAN relay, or spar an AI Link opponent!</div>
        <div class="pg-pvp-party-strip">${partyPills}</div>
        <div class="pg-pvp-room-row">
          <label for="pg-pvp-room">ROOM CODE</label>
          <input id="pg-pvp-room" type="text" maxlength="8" value="GRID" />
          <button type="button" class="fr-cmd-btn" id="pg-pvp-rand">RANDOM</button>
        </div>
        <div class="pg-pvp-actions">
          <button type="button" class="fr-cmd-btn primary" id="pg-pvp-join">JOIN LINK ROOM</button>
          <button type="button" class="fr-cmd-btn" id="pg-pvp-spar">LINK SPAR (AI)</button>
        </div>
        <div class="pg-pvp-status" id="pg-pvp-status">Ready to connect. Share a Room Code with Player 2!</div>
      </div>
    `;

    const statusEl = this.modalBody.querySelector<HTMLElement>('#pg-pvp-status')!;
    const roomInput = this.modalBody.querySelector<HTMLInputElement>('#pg-pvp-room')!;

    this.modalBody.querySelector('#pg-pvp-close')?.addEventListener('click', closeLobby);
    this.modalBody.querySelector('#pg-pvp-rand')?.addEventListener('click', () => {
      const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
      let code = '';
      for (let i = 0; i < 4; i++) code += chars[Math.floor(Math.random() * chars.length)];
      roomInput.value = code;
    });

    this.modalBody.querySelector('#pg-pvp-join')?.addEventListener('click', () => {
      const code = roomInput.value.trim().toUpperCase() || 'GRID';
      roomInput.value = code;
      activeLink?.leave();
      activeLink = new PvpLinkClient({
        onStatus: (s) => {
          statusEl.textContent = s;
        },
        onPeerMatched: (peer, sharedSeed) => {
          const link = activeLink;
          activeLink = null;
          this.closeModal();
          const session = createPvpSession(
            sharedSeed,
            {
              name: this.trainerProfile.name,
              archetype: this.trainerProfile.archetype,
              cardDataUrl: this.bakedCardDataUrl ?? undefined,
            },
            this.party,
            peer.trainer,
            peer.party
          );
          this.launchPvpBattle(session, link);
        },
        onPeerAction: () => {},
        onPeerSwitch: () => {},
        onPeerLeft: () => {
          statusEl.textContent = `Opponent disconnected from room ${code}.`;
        },
      });
      activeLink.joinRoom(
        code,
        {
          name: this.trainerProfile.name,
          archetype: this.trainerProfile.archetype,
          cardDataUrl: this.bakedCardDataUrl ?? undefined,
        },
        this.party
      );
    });

    this.modalBody.querySelector('#pg-pvp-spar')?.addEventListener('click', () => {
      activeLink?.leave();
      activeLink = null;
      this.closeModal();
      const mirrorParty = this.party.map((m) => structuredClone(m));
      const session = createPvpSession(
        Math.floor(Math.random() * 0x7fffffff) || 2025,
        {
          name: this.trainerProfile.name,
          archetype: this.trainerProfile.archetype,
          cardDataUrl: this.bakedCardDataUrl ?? undefined,
        },
        this.party,
        { name: 'LINK RIVAL', archetype: 'ace' },
        mirrorParty
      );
      this.launchPvpBattle(session, null);
    });
  }

  private launchPvpBattle(session: PvpSessionState, linkClient: PvpLinkClient | null): void {
    this.sound.unlock();
    this.sound.playEncounterStart();
    this.callbacks.onBattleStateChanged(true);

    let pendingMyAction: PvpAction | null = null;
    let pendingPeerAction: PvpAction | null = null;
    let switchMode = false;

    const cleanupPvp = (msg: string) => {
      linkClient?.leave();
      this.battleOverlay.classList.remove('visible');
      this.battleOverlay.innerHTML = '';
      this.callbacks.onBattleStateChanged(false);
      this.callbacks.onToast(msg, 3000);
    };

    const tryAdvanceTurn = () => {
      if (!pendingMyAction || !pendingPeerAction) {
        renderPvpArena();
        return;
      }
      const myAct = pendingMyAction;
      const peerAct = pendingPeerAction;
      pendingMyAction = null;
      pendingPeerAction = null;
      const res = resolvePvpTurn(this.engine.db, session, myAct, peerAct);

      if (!linkClient && res.peerNeedsSwitch) {
        const nextIdx = session.peerParty.findIndex((m) => m.hp > 0);
        if (nextIdx !== -1) applyPvpForcedSwitch(session, 'peer', nextIdx);
      }

      renderPvpArena();
      if (res.winner) {
        window.setTimeout(() => {
          const outcomeMsg =
            res.winner === 'me'
              ? `PVP Victory! Defeated ${session.peer.name}!`
              : res.winner === 'peer'
                ? `${session.peer.name} won the Link Battle!`
                : 'Link Battle ended in a draw!';
          cleanupPvp(outcomeMsg);
        }, 1400);
      }
    };

    const submitMyAction = (act: PvpAction) => {
      if (session.winner || pendingMyAction) return;
      pendingMyAction = act;
      if (linkClient) {
        linkClient.sendTurnAction(session.turn, act);
      } else {
        const aiMon = session.peerParty[session.peerActiveIdx];
        const usable = aiMon.moves
          .map((m, idx) => (m.pp > 0 ? idx : -1))
          .filter((idx) => idx >= 0);
        const pick = usable.length > 0 ? usable[Math.floor(Math.random() * usable.length)] : 0;
        pendingPeerAction = { kind: 'move', moveIdx: pick };
      }
      tryAdvanceTurn();
    };

    if (linkClient) {
      const anyLink = linkClient as unknown as { callbacks: Record<string, unknown> };
      anyLink.callbacks.onPeerAction = (turn: number, action: PvpAction) => {
        if (turn === session.turn) {
          pendingPeerAction = action;
          tryAdvanceTurn();
        }
      };
      anyLink.callbacks.onPeerSwitch = (partyIdx: number) => {
        applyPvpForcedSwitch(session, 'peer', partyIdx);
        renderPvpArena();
      };
      anyLink.callbacks.onPeerLeft = () => {
        if (!session.winner) {
          session.winner = 'me';
          session.log.push(`${session.peer.name} disconnected — you win by forfeit!`);
          renderPvpArena();
          window.setTimeout(() => cleanupPvp('Opponent disconnected — PVP Victory!'), 1200);
        }
      };
    }

    const renderPvpArena = () => {
      const myMon = session.myParty[session.myActiveIdx];
      const peerMon = session.peerParty[session.peerActiveIdx];
      const myPct = Math.max(0, Math.round((myMon.hp / Math.max(1, myMon.maxHp)) * 100));
      const peerPct = Math.max(0, Math.round((peerMon.hp / Math.max(1, peerMon.maxHp)) * 100));
      const hpColor = (pct: number) => (pct <= 20 ? '#ef4444' : pct <= 50 ? '#eab308' : '#22c55e');

      const dots = (party: typeof session.myParty) =>
        party
          .map((m) => `<span class="pg-pvp-ball ${m.hp > 0 ? 'alive' : 'fnt'}"></span>`)
          .join('');

      let cmdHtml = '';
      if (session.winner) {
        cmdHtml = `<div class="pg-pvp-wait">${session.winner === 'me' ? 'VICTORY!' : session.winner === 'peer' ? 'DEFEAT!' : 'DRAW!'}</div>`;
      } else if (session.myNeedsSwitch) {
        cmdHtml = `
          <div class="pg-pvp-switch-grid">
            ${session.myParty
              .map((m, idx) =>
                m.hp > 0 && idx !== session.myActiveIdx
                  ? `<button type="button" class="pg-pvp-move-btn" data-pvp-fswitch="${idx}"><strong>${m.name}</strong><span>Lv${m.level} · ${m.hp}/${m.maxHp} HP</span></button>`
                  : ''
              )
              .join('')}
          </div>
        `;
      } else if (pendingMyAction) {
        cmdHtml = `<div class="pg-pvp-wait">Waiting for ${session.peer.name}'s move...</div>`;
      } else if (switchMode) {
        cmdHtml = `
          <div class="pg-pvp-switch-grid">
            ${session.myParty
              .map((m, idx) =>
                m.hp > 0 && idx !== session.myActiveIdx
                  ? `<button type="button" class="pg-pvp-move-btn" data-pvp-switch="${idx}"><strong>${m.name}</strong><span>Lv${m.level} · ${m.hp}/${m.maxHp} HP</span></button>`
                  : ''
              )
              .join('')}
            <button type="button" class="fr-cmd-btn" id="pg-pvp-back">BACK</button>
          </div>
        `;
      } else {
        cmdHtml = `
          <div class="pg-pvp-moves-grid">
            ${myMon.moves
              .map(
                (mv, idx) => `
              <button type="button" class="pg-pvp-move-btn" data-pvp-move="${idx}" ${mv.pp <= 0 ? 'disabled' : ''}>
                <strong>${mv.name}</strong>
                <span>${mv.typeName.toUpperCase()} · PP ${mv.pp}/${mv.maxPp}</span>
              </button>
            `
              )
              .join('')}
          </div>
          <div class="pg-pvp-foot-btns">
            <button type="button" class="fr-cmd-btn" id="pg-pvp-switch-tab">SWITCH</button>
            <button type="button" class="fr-cmd-btn" id="pg-pvp-forfeit">FORFEIT</button>
          </div>
        `;
      }

      const recentLog = session.log.slice(-4).map((l) => `<div>${l}</div>`).join('');

      this.battleOverlay.innerHTML = `
        <div class="pg-pvp-arena">
          <div class="pg-pvp-topbar">
            <span>LINK BATTLE · TURN ${session.turn}</span>
            <span>${session.me.name} vs ${session.peer.name}</span>
          </div>
          <div class="pg-pvp-stage">
            <div class="pg-pvp-fighter enemy">
              <div class="pg-pvp-hud-box">
                <div class="pg-pvp-hud-row"><strong>${peerMon.name}</strong><span>Lv${peerMon.level}</span></div>
                <div class="pg-pvp-hp-track"><div class="pg-pvp-hp-fill" style="width:${peerPct}%;background:${hpColor(peerPct)}"></div></div>
                <div class="pg-pvp-balls">${dots(session.peerParty)}</div>
              </div>
              <img class="pg-pvp-sprite" src="${this.engine.getSpriteUrl(peerMon.species, 'front', false)}" alt="${peerMon.name}" />
            </div>
            <div class="pg-pvp-fighter player">
              <img class="pg-pvp-sprite" src="${this.engine.getSpriteUrl(myMon.species, 'back', false)}" alt="${myMon.name}" />
              <div class="pg-pvp-hud-box">
                <div class="pg-pvp-hud-row"><strong>${myMon.name}</strong><span>Lv${myMon.level}</span></div>
                <div class="pg-pvp-hp-track"><div class="pg-pvp-hp-fill" style="width:${myPct}%;background:${hpColor(myPct)}"></div></div>
                <div class="pg-pvp-hp-num">${myMon.hp}/${myMon.maxHp} HP · ${dots(session.myParty)}</div>
              </div>
            </div>
          </div>
          <div class="pg-pvp-log">${recentLog}</div>
          <div class="pg-pvp-cmd-panel">${cmdHtml}</div>
        </div>
      `;

      this.battleOverlay.querySelectorAll<HTMLButtonElement>('[data-pvp-move]').forEach((b) => {
        b.addEventListener('click', () => {
          this.sound.playSfx('ui_confirm');
          submitMyAction({ kind: 'move', moveIdx: Number(b.dataset.pvpMove) });
        });
      });
      this.battleOverlay.querySelectorAll<HTMLButtonElement>('[data-pvp-switch]').forEach((b) => {
        b.addEventListener('click', () => {
          switchMode = false;
          this.sound.playSfx('ui_confirm');
          submitMyAction({ kind: 'switch', partyIdx: Number(b.dataset.pvpSwitch) });
        });
      });
      this.battleOverlay.querySelectorAll<HTMLButtonElement>('[data-pvp-fswitch]').forEach((b) => {
        b.addEventListener('click', () => {
          const idx = Number(b.dataset.pvpFswitch);
          applyPvpForcedSwitch(session, 'me', idx);
          linkClient?.sendForcedSwitch(idx);
          renderPvpArena();
        });
      });
      this.battleOverlay.querySelector('#pg-pvp-switch-tab')?.addEventListener('click', () => {
        switchMode = true;
        renderPvpArena();
      });
      this.battleOverlay.querySelector('#pg-pvp-back')?.addEventListener('click', () => {
        switchMode = false;
        renderPvpArena();
      });
      this.battleOverlay.querySelector('#pg-pvp-forfeit')?.addEventListener('click', () => {
        submitMyAction({ kind: 'forfeit' });
      });
    };

    void this.playEncounterTransition().then(() => {
      this.battleOverlay.classList.add('visible');
      renderPvpArena();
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
    const repelTag = this.store.repelSteps > 0 ? ` · REPEL ${this.store.repelSteps}` : '';
    this.zoneSubEl.textContent = `GRID (${row}, ${col}) · ${facing.toUpperCase()}${repelTag}`;
  }

  /** Plays the canonical FireRed overworld track for the current surface. */
  public setOverworldMusic(sem: number): void {
    const song =
      sem === 2 // SEM_TALL_GRASS
        ? FireRedBgm.VIRIDIAN_FOREST
        : sem === 5 // SEM_ROAD_MAIN
          ? FireRedBgm.ROUTE_3
          : sem === 7 // SEM_ROAD_PATH
            ? FireRedBgm.ROUTE_24
            : sem === 1 // SEM_WATER
              ? FireRedBgm.ROUTE_11
              : FireRedBgm.ROUTE_1;
    this.sound.setOverworldSong(song);
  }

  public recordStep(): { repelExpired: boolean; poisonFainted: string[] } {
    const res = this.store.recordStep();
    if (res.repelExpired) {
      this.callbacks.onToast("REPEL's effect wore off!", 2200);
    }
    if (res.poisonFainted.length > 0) {
      this.callbacks.onToast(`${res.poisonFainted.join(', ')} fainted from poison!`, 2600);
      if (this.store.party.every((m) => m.hp <= 0)) {
        this.store.healParty(false);
        this.callbacks.onToast('All POKéMON fainted! Rushed back to PokéCenter!', 3000);
      }
    }
    if (this.store.stepsWalked % 10 === 0) {
      this.saveProgress();
    }
    return res;
  }

  /** Authentic FireRed tall grass step check honoring Repel, Cleanse Tag, Illuminate & Stench. */
  public checkGrassEncounterStep(inTallGrass: boolean): boolean {
    const enteringGrass = inTallGrass && !this.wasInTallGrass;
    this.wasInTallGrass = inTallGrass;
    if (!inTallGrass || this.isOverlayOpen()) return false;
    const triggered = this.encounterTracker.shouldTrigger(
      20,
      this.store.activeLead,
      this.store.repelSteps > 0,
      this.engine.rng,
      enteringGrass
    );
    if (!triggered) return false;
    const candidate = this.engine.rollWildEncounter('MAP_ROUTE1');
    if (!isWildAllowedByRepel(this.store.party, candidate.level, this.store.repelSteps)) {
      return false;
    }
    this.startWildEncounter(candidate.species, candidate.level, 'longgrass');
    return true;
  }

  public isDialogueOpen(): boolean {
    return this.dialogueBox.classList.contains('visible');
  }

  public isOverlayOpen(): boolean {
    return this.activeModal !== null || this.isBattleActive || this.isDialogueOpen();
  }

  public closeDialogue(): void {
    this.dialogueBox.classList.remove('visible');
  }

  public showDialogue(text: string, buttons: Array<{ label: string; primary?: boolean; onClick: () => void }> = []): void {
    this.dialogueTextEl.textContent = text;
    this.dialogueActionsEl.innerHTML = '';
    const dialogueButtons = buttons.length > 0
      ? buttons
      : [{ label: 'CLOSE', primary: true, onClick: () => this.closeDialogue() }];
    for (const b of dialogueButtons) {
      const el = document.createElement('button');
      el.className = b.primary ? 'fr-cmd-btn primary' : 'fr-cmd-btn';
      el.textContent = b.label;
      el.addEventListener('click', b.onClick);
      this.dialogueActionsEl.appendChild(el);
    }
    this.dialogueBox.classList.add('visible');
  }

  private dismissDialogueButton(label: string): { label: string; onClick: () => void } {
    return { label, onClick: () => this.closeDialogue() };
  }

  public interactNpc(npc: NpcSpec): void {
    if (npc.role === 'guide') {
      this.showDialogue(`${npc.name}: "${npc.dialogue}"`);
      return;
    }
    if (npc.role === 'healer') {
      this.showDialogue(`${npc.name}: "${npc.dialogue}"`, [
        {
          label: 'Heal Team',
          primary: true,
          onClick: () => {
            this.store.healParty(true);
            this.saveProgress();
            this.sound.playSfx('ui_heal');
            this.closeModal();
            this.callbacks.onToast('Your party was restored to full HP & PP!');
          },
        },
        { label: 'No thanks', onClick: () => this.closeModal() },
      ]);
      return;
    }
    if (npc.role === 'trainer' && npc.trainerSlug) {
      const defeated = this.store.defeatedTrainers.includes(npc.id);
      const line = defeated && npc.defeatedDialogue ? npc.defeatedDialogue : npc.dialogue;
      const btnLabel = defeated ? 'Rematch!' : 'Battle!';
      this.showDialogue(`${npc.name}: "${line}"`, [
        {
          label: btnLabel,
          primary: true,
          onClick: () => {
            this.closeModal();
            this.startTrainerBattle(
              npc.trainerSlug!,
              'grass',
              undefined,
              npc.id,
              npc.rewardMoney ?? 120
            );
          },
        },
        { label: 'Later', onClick: () => this.closeModal() },
      ]);
    }
  }

  public interactDoor(bldg: BuildingSpec): void {
    if (bldg.kind === 'pokecenter') {
      this.showDialogue(`Welcome to ${bldg.name}! How may we assist your team today?`, [
        {
          label: 'HEAL TEAM',
          primary: true,
          onClick: () => {
            this.store.healParty(true);
            this.sound.playSfx('ui_heal');
            this.saveProgress();
            this.closeDialogue();
            this.callbacks.onToast('Team restored to full HP, PP & status cured!', 2400);
          },
        },
        {
          label: "BILL'S PC",
          onClick: () => {
            this.closeDialogue();
            this.openModal('pc');
          },
        },
        this.dismissDialogueButton('CANCEL'),
      ]);
      return;
    }

    if (bldg.kind === 'pokemart') {
      this.showDialogue(`Welcome to ${bldg.name}! Browse FireRed Mart supplies or claim event stock?`, [
        {
          label: 'SHOP MART',
          primary: true,
          onClick: () => {
            this.closeDialogue();
            this.openModal('mart');
          },
        },
        {
          label: 'FREE +3',
          onClick: () => {
            this.store.restock();
            this.saveProgress();
            this.closeDialogue();
            this.callbacks.onToast('Received +2 Poké Balls & +1 Potion!', 2400);
          },
        },
        this.dismissDialogueButton('LEAVE'),
      ]);
      return;
    }

    if (bldg.kind.includes('gym')) {
      const nextChallenge =
        GYM_CHALLENGERS.find((g) => !this.store.badges.find((b) => b.id === g.badgeId)?.earned) ??
        GYM_CHALLENGERS[0];
      const trainer = this.engine.db.trainers?.[nextChallenge.slug];
      const trainerLabel = trainer ? `${trainer.class} ${trainer.name}` : 'Gym Challenger';
      this.showDialogue(`${bldg.name} — Challenge ${trainerLabel}?`, [
        {
          label: 'CHALLENGE',
          primary: true,
          onClick: () => {
            this.closeDialogue();
            this.startTrainerBattle(nextChallenge.slug, 'building', nextChallenge.badgeId);
          },
        },
        this.dismissDialogueButton('CLOSE'),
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
    this.selectedPartyIdx = 0;
    this.activeModal = 'party';
    this.modalOverlay.classList.add('visible');
    this.renderModal();
  }

  public openSummaryScreen(partyIdx: number, page: SummaryPage = 'info'): void {
    if (!this.party[partyIdx]) return;
    this.summaryMonIdx = partyIdx;
    this.summaryPage = page;
    this.summaryMoveIdx = 0;
    this.activeModal = 'summary';
    this.modalOverlay.classList.add('visible');
    const mon = this.party[partyIdx];
    void this.sound.playCry(this.engine.db, mon.species, { mode: 'normal' });
    this.renderModal();
  }

  public setTrainerProfile(profile: TrainerProfile, baked?: BakedCharacterOutput | null, updateStarter = false): void {
    this.store.setTrainerProfile(profile);
    if (baked) {
      this.bakedCardDataUrl = baked.cardDataUrl;
    }
    if (updateStarter && this.party.length > 0) {
      this.store.syncStarter(profile.starterSpecies as StarterSlug);
    }
    this.saveProgress();
    if (this.activeModal === 'trainer') {
      this.renderModal();
    }
  }

  public openModal(kind: Exclude<ActiveModal, null>): void {
    if (kind === 'bag') {
      this.openBag(false);
      return;
    }
    if (kind === 'party') {
      this.openPartyScreen('overworld');
      return;
    }
    if (kind === 'summary') {
      this.openSummaryScreen(0);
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

  private returnToBag(): void {
    this.activeModal = 'bag';
    this.pendingItemSlug = null;
    this.partyReturnToBag = false;
    this.renderModal();
  }

  private getPocketEntries(pocket: BagPocket): BagEntry[] {
    return buildPocketEntries(this.engine.db, this.bag, pocket);
  }

  private renderModal(): void {
    this.modalWindow.className = `fr-modal-window fr-modal-${this.activeModal ?? 'default'}`;

    if (this.activeModal === 'party') {
      const isItemUse = this.partyContext === 'bag-item' && this.pendingItemSlug;
      const isBattleSwitch = this.partyContext === 'battle-switch';
      const pendingName = itemDisplayName(this.engine.db, isItemUse ? this.pendingItemSlug : null);
      const promptText = isItemUse
        ? `Use ${pendingName} on which POKéMON?`
        : isBattleSwitch
          ? 'Choose a POKéMON to send out.'
          : 'Tap card: SUMMARY · Tap again: MAKE LEAD.';

      this.modalBody.innerHTML = partyModalHtml({
        party: this.party,
        promptText,
        showClose: !this.forcedBattleSwitch,
        showCancel: !this.forcedBattleSwitch,
        cancelLabel: isItemUse ? 'BACK' : 'CANCEL',
      });

      if (this.partyContext === 'overworld') {
        const footer = this.modalBody.querySelector('.fr-party-footer');
        if (footer) {
          const sumBtn = document.createElement('button');
          sumBtn.className = 'fr-cmd-btn primary';
          sumBtn.textContent = 'SUMMARY';
          sumBtn.addEventListener('click', () => {
            this.sound.playSfx('ui_confirm');
            this.openSummaryScreen(this.selectedPartyIdx);
          });
          footer.insertBefore(sumBtn, footer.querySelector('#fr-party-cancel'));
        }
      }

      const returnOrClose = () => {
        this.sound.playSfx('ui_cancel');
        if (this.partyContext === 'bag-item' || this.partyReturnToBag) {
          this.returnToBag();
        } else {
          const wasWasmSwitch = this.partyContext === 'battle-switch' && this.wasmStage !== null;
          this.closeModal();
          if (wasWasmSwitch) this.wasmStage?.submitSwitch(6);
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
            const slug = this.pendingItemSlug;
            if ((this.bag.items[slug] ?? 0) <= 0) {
              this.callbacks.onToast('Out of that item!');
              return;
            }
            if (this.bagOpenedFromBattle && this.isBattleActive) {
              if (this.wasmStage && (slug === 'ether' || slug === 'max_ether' || slug === 'leppa_berry')) {
                this.openMoveSelectForItem(slug, i);
                return;
              }
              this.closeModal();
              if (this.wasmStage) {
                const itemId = resolveItemId(this.engine.db, slug);
                this.wasmStage.submitBagItem(itemId, i);
                return;
              }
              void this.runBattleTurn({ kind: 'item', itemSlug: slug, partyIdx: i });
              return;
            }
            const res = this.store.useItemOnPartyMember(slug, i);
            if (!res.used) {
              this.callbacks.onToast(res.message);
              return;
            }
            this.sound.playSfx(res.evolvedFrom ? 'level_up' : 'ui_heal');
            this.saveProgress();
            this.callbacks.onToast(res.message);
            this.returnToBag();
            return;
          }

          // Mode 2: Switch active lead in battle
          if (this.partyContext === 'battle-switch' && this.isBattleActive) {
            if (picked.hp <= 0) {
              this.callbacks.onToast(`${picked.name} has no energy left!`);
              return;
            }
            if (this.wasmStage) {
              this.closeModal();
              this.wasmStage.submitSwitch(i);
              return;
            }
            if (i === 0) {
              this.callbacks.onToast(`${picked.name} is already out!`);
              return;
            }
            const wasForced = this.forcedBattleSwitch;
            this.closeModal();
            if (wasForced) {
              const events = this.store.sendOutPlayerReplacement(i);
              void this.playAndUnlock(events);
            } else {
              void this.runBattleTurn({ kind: 'switch', partyIdx: i });
            }
            return;
          }

          // Mode 3: Overworld select -> Summary or second tap -> Make Lead
          if (this.selectedPartyIdx !== i) {
            this.selectedPartyIdx = i;
            this.sound.playSfx('ui_cursor');
            this.modalBody.querySelectorAll('.fr-party-card').forEach((el, idx) => {
              el.classList.toggle('selected', idx === i);
            });
            const promptEl = this.modalBody.querySelector('.fr-party-prompt');
            if (promptEl) promptEl.textContent = `${picked.name}: Tap SUMMARY or tap again to MAKE LEAD.`;
            return;
          }

          if (this.store.reorderLead(i)) {
            this.selectedPartyIdx = 0;
            this.sound.playSfx('ui_confirm');
            this.saveProgress();
            this.callbacks.onToast(`${picked.name} set as Lead Creature!`, 1800);
            this.renderModal();
          } else {
            this.openSummaryScreen(i);
          }
        });
      });
      return;
    }

    if (this.activeModal === 'summary') {
      const mon = this.party[this.summaryMonIdx] ?? this.party[0];
      const sp = this.engine.getSpecies(mon.species);
      const ab = this.engine.data.getAbility(mon.ability);
      const nextExp = getExpForLevel(this.engine.db, mon.species, Math.min(100, mon.level + 1));
      const expToNext = mon.level >= 100 ? 0 : Math.max(0, nextExp - mon.exp);
      this.modalBody.innerHTML = summaryModalHtml({
        mon,
        page: this.summaryPage,
        dexId: sp?.pokedex?.dexId ?? sp?.id ?? 1,
        typeNames:
          mon.types[0] === mon.types[1]
            ? [this.engine.getTypeName(mon.types[0])]
            : [this.engine.getTypeName(mon.types[0]), this.engine.getTypeName(mon.types[1])],
        natureName: this.engine.db.natures[mon.nature]?.name ?? 'HARDY',
        abilityName: ab?.name ?? 'NONE',
        abilityDesc: ab?.description ?? '',
        expToNext,
        expPct: getExpProgressPct(this.engine.db, mon),
        trainerName: this.trainerProfile.name,
        trainerIdNo: this.trainerProfile.trainerIdNo,
        heldItemName: mon.heldItem ? itemDisplayName(this.engine.db, mon.heldItem) : 'NONE',
        selectedMoveIdx: this.summaryMoveIdx,
        moveDescriptions: mon.moves.map((m) => this.engine.db.moves[String(m.moveId)]?.description ?? ''),
      });

      this.modalBody.querySelectorAll<HTMLButtonElement>('[data-sum-page]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.sound.playSfx('ui_cursor');
          this.summaryPage = btn.dataset.sumPage as SummaryPage;
          this.renderModal();
        });
      });
      this.modalBody.querySelectorAll<HTMLButtonElement>('[data-sum-move]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.sound.playSfx('ui_cursor');
          this.summaryMoveIdx = Number(btn.dataset.sumMove);
          this.renderModal();
        });
      });
      this.modalBody.querySelector('#fr-sum-back')?.addEventListener('click', () => {
        this.sound.playSfx('ui_cancel');
        this.openPartyScreen('overworld');
      });
      return;
    }

    if (this.activeModal === 'bag') {
      const entries = this.getPocketEntries(this.bagPocket);
      if (!entries.some((e) => e.slug === this.selectedBagSlug)) {
        this.selectedBagSlug = entries[0]?.slug ?? '';
      }
      const activeEntry = entries.find((e) => e.slug === this.selectedBagSlug) ?? entries[0];
      const activeRec = activeEntry ? this.engine.db.items[activeEntry.slug] : undefined;
      const isOverworldBlocked =
        !this.bagOpenedFromBattle && Boolean(activeRec?.battleBoost || activeEntry?.slug === 'poke_doll');
      const isBattleBlocked =
        this.bagOpenedFromBattle &&
        Boolean(activeRec && (activeRec.levelUp || activeRec.evoStone || activeRec.repelSteps || activeRec.sacredAsh));

      const isTrainerCtx = this.wasmIsTrainerBattle || Boolean(this.store.battle?.isTrainer);
      const canUseInContext =
        Boolean(activeEntry && activeEntry.count > 0) &&
        !isOverworldBlocked &&
        !isBattleBlocked &&
        (activeEntry?.kind === 'items' || (activeEntry?.kind === 'balls' && this.bagOpenedFromBattle && !isTrainerCtx));

      const useLabel =
        activeEntry?.kind === 'balls'
          ? this.bagOpenedFromBattle
            ? isTrainerCtx
              ? 'TRAINER'
              : 'THROW'
            : 'BATTLE ONLY'
          : activeEntry?.kind === 'key'
            ? 'CHECK'
            : isOverworldBlocked
              ? 'BATTLE ONLY'
              : 'USE';

      this.modalBody.innerHTML = bagModalHtml({
        pocket: this.bagPocket,
        entries,
        selectedSlug: this.selectedBagSlug,
        canUseInContext,
        useLabel,
      });

      this.modalBody.querySelector('#fr-modal-close')!.addEventListener('click', () => {
        this.sound.playSfx('ui_cancel');
        const wasWasmBag = this.bagOpenedFromBattle && this.wasmStage !== null;
        this.closeModal();
        if (wasWasmBag) this.wasmStage?.submitBagItem(0, 0);
      });

      this.modalBody.querySelectorAll<HTMLButtonElement>('[data-pocket]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.sound.playSfx('ui_cursor');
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
          if (!this.bagOpenedFromBattle || !this.isBattleActive) {
            this.callbacks.onToast('Save Capture Balls for wild encounters!');
            return;
          }
          if (this.wasmIsTrainerBattle || this.store.battle?.isTrainer) {
            this.callbacks.onToast("The TRAINER blocked the BALL! Don't be a thief!");
            return;
          }
          this.throwBallInBattle(entry.slug);
          return;
        }
        const itemRec = this.engine.db.items[entry.slug];
        if (itemRec?.repelSteps && itemRec.repelSteps > 0) {
          if (this.bagOpenedFromBattle) {
            this.callbacks.onToast("Can't use REPEL in battle!");
            return;
          }
          const repRes = this.store.activateRepel(entry.slug);
          this.callbacks.onToast(repRes.message, 2200);
          this.saveProgress();
          this.renderModal();
          return;
        }
        if (entry.slug === 'poke_doll') {
          if (!this.bagOpenedFromBattle) {
            this.callbacks.onToast("OAK: This isn't the time to use that!");
            return;
          }
          this.closeModal();
          if (this.wasmStage) {
            this.wasmStage.submitBagItem(resolveItemId(this.engine.db, 'poke_doll'), 0);
            return;
          }
          void this.runBattleTurn({ kind: 'item', itemSlug: 'poke_doll', partyIdx: 0 });
          return;
        }
        if (itemRec?.battleBoost) {
          if (!this.bagOpenedFromBattle) {
            this.callbacks.onToast("OAK: This isn't the time to use that!");
            return;
          }
          this.closeModal();
          if (this.wasmStage) {
            this.wasmStage.submitBagItem(resolveItemId(this.engine.db, entry.slug), 0);
            return;
          }
          void this.runBattleTurn({ kind: 'item', itemSlug: entry.slug, partyIdx: 0 });
          return;
        }
        if (itemRec?.sacredAsh) {
          if (this.bagOpenedFromBattle) {
            this.callbacks.onToast("Can't use SACRED ASH in battle!");
            return;
          }
          const ashRes = this.store.useItemOnPartyMember(entry.slug, 0);
          this.callbacks.onToast(ashRes.message);
          this.saveProgress();
          this.renderModal();
          return;
        }
        this.openPartyScreen('bag-item', { itemSlug: entry.slug, returnToBag: !this.bagOpenedFromBattle });
      };

      this.modalBody.querySelectorAll<HTMLButtonElement>('[data-bag-slug]').forEach((row) => {
        row.addEventListener('click', () => {
          const slug = row.dataset.bagSlug ?? '';
          if (this.selectedBagSlug === slug) {
            triggerSelectedItem(slug);
          } else {
            this.sound.playSfx('ui_cursor');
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

    if (this.activeModal === 'mart') {
      const entries = POKEMART_STOCK.map((st) => {
        const rec = this.engine.db.items[st.slug];
        const owned = st.pocket === 'balls' ? (this.bag.capsules[st.slug] ?? 0) : (this.bag.items[st.slug] ?? 0);
        return {
          slug: st.slug,
          name: rec?.name ?? st.slug.toUpperCase(),
          price: st.price,
          desc: rec?.description ?? '',
          icon: `/assets/ui/items/${st.slug}.png`,
          owned,
        };
      });
      this.modalBody.innerHTML = martModalHtml({
        money: this.store.money,
        selectedSlug: this.selectedMartSlug,
        entries,
      });
      this.modalBody.querySelector('#fr-modal-close')?.addEventListener('click', () => {
        this.sound.playSfx('ui_cancel');
        this.closeModal();
      });
      this.modalBody.querySelectorAll<HTMLButtonElement>('[data-mart-slug]').forEach((row) => {
        row.addEventListener('click', () => {
          this.sound.playSfx('ui_cursor');
          this.selectedMartSlug = row.dataset.martSlug ?? 'poke_ball';
          this.renderModal();
        });
      });
      this.modalBody.querySelector('#fr-mart-buy')?.addEventListener('click', () => {
        const stock = POKEMART_STOCK.find((s) => s.slug === this.selectedMartSlug) ?? POKEMART_STOCK[0];
        const res = this.store.buyMartItem(stock.slug, stock.price, stock.pocket, 1);
        this.sound.playSfx(res.ok ? 'ui_confirm' : 'ui_cancel');
        this.callbacks.onToast(res.message, 1800);
        if (res.ok) this.saveProgress();
        this.renderModal();
      });
      return;
    }

    if (this.activeModal === 'pc') {
      this.modalBody.innerHTML = pcBoxModalHtml({
        party: this.party,
        box: this.store.pcBox,
      });
      this.modalBody.querySelector('#fr-modal-close')?.addEventListener('click', () => this.closeModal());
      this.modalBody.querySelectorAll<HTMLButtonElement>('[data-pc-deposit]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const idx = Number(btn.dataset.pcDeposit);
          if (this.store.depositToBox(idx)) {
            this.sound.playSfx('ui_confirm');
            this.saveProgress();
            this.renderModal();
          }
        });
      });
      this.modalBody.querySelectorAll<HTMLButtonElement>('[data-pc-withdraw]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const idx = Number(btn.dataset.pcWithdraw);
          if (this.store.withdrawFromBox(idx)) {
            this.sound.playSfx('ui_confirm');
            this.saveProgress();
            this.renderModal();
          }
        });
      });
      return;
    }

    if (this.activeModal === 'trainer') {
      const earnedCount = this.badges.filter((b) => b.earned).length;
      const preset = ARCHETYPE_PRESETS[this.trainerProfile.archetype] ?? ARCHETYPE_PRESETS.ace;
      const cardImgSrc = this.bakedCardDataUrl ?? preset.cardUrl;
      this.modalBody.innerHTML = trainerModalHtml({
        profile: this.trainerProfile,
        badges: this.badges,
        earnedCount,
        creaturesCaught: this.creaturesCaught,
        stepsWalked: this.stepsWalked,
        cardImgSrc,
      });
      this.modalBody.querySelector('#fr-open-customizer')?.addEventListener('click', () => {
        this.closeModal();
        this.callbacks.onOpenCustomizer?.();
      });
      this.modalBody.querySelector('#fr-modal-close')!.addEventListener('click', () => this.closeModal());
    }
  }

  private throwBallInBattle(capType: string): void {
    if (!this.isBattleActive) {
      this.callbacks.onToast('Out of those Balls!');
      return;
    }
    this.closeModal();
    if (this.wasmStage) {
      const itemId = resolveItemId(this.engine.db, capType);
      this.wasmStage.submitBagItem(itemId, 0);
      return;
    }
    void this.runBattleTurn({ kind: 'ball', ballSlug: capType });
  }

  private getWasmEngine(): Promise<FireRedWasmEngine> {
    if (!this.wasmEnginePromise) {
      this.wasmEnginePromise = FireRedWasmEngine.loadFromUrl('/wasm/firered.wasm');
    }
    return this.wasmEnginePromise;
  }

  private openMoveSelectForItem(slug: string, partyIdx: number): void {
    const mon = this.party[partyIdx];
    if (!mon || !this.wasmStage) return;
    const itemName = itemDisplayName(this.engine.db, slug);
    const rows = mon.moves
      .map(
        (m, mIdx) =>
          `<button class="pg-move-pick-btn" data-move-idx="${mIdx}"><span>${m.name}</span><span>PP ${m.pp}/${m.maxPp}</span></button>`
      )
      .join('');
    this.modalBody.innerHTML = `
      <div style="padding:12px 14px;">
        <div style="font-weight:800;margin-bottom:6px;">Restore PP of which move with ${itemName}?</div>
        <div class="pg-move-pick-list">${rows}</div>
        <button id="pg-move-pick-back" class="fr-cmd-btn">BACK</button>
      </div>
    `;
    this.modalBody.querySelector('#pg-move-pick-back')?.addEventListener('click', () => {
      this.sound.playSfx('ui_cancel');
      this.renderModal();
    });
    this.modalBody.querySelectorAll<HTMLButtonElement>('[data-move-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const moveIdx = Number(btn.dataset.moveIdx);
        const itemId = resolveItemId(this.engine.db, slug);
        this.sound.playSfx('ui_confirm');
        this.closeModal();
        this.wasmStage?.submitBagItem(itemId, partyIdx, moveIdx);
      });
    });
  }

  private playEncounterTransition(): Promise<void> {
    if (typeof document === 'undefined') return Promise.resolve();
    const fx = document.createElement('div');
    fx.className = 'pg-encounter-transition';
    for (let i = 0; i < 8; i++) {
      const bar = document.createElement('div');
      bar.className = 'pg-encounter-shutter';
      fx.appendChild(bar);
    }
    document.body.appendChild(fx);
    return new Promise((resolve) => {
      window.setTimeout(() => {
        fx.remove();
        resolve();
      }, 560);
    });
  }

  private launchWasmStage(wasm: FireRedWasmEngine, isTrainer: boolean): void {
    this.closeModal();
    this.closeDialogue();
    this.wasmIsTrainerBattle = isTrainer;
    this.sound.wasmAudio.pauseForBattle();
    this.battleOverlay.classList.add('visible');
    this.callbacks.onBattleStateChanged(true);
    this.wasmStage = new WasmBattleStage(this.battleOverlay, wasm, this.engine.db, this.sound, {
      onNeedBag: () => {
        wasm.syncWasmToState(this.store.state, this.engine.db, BattleOutcome.NONE);
        this.openBag(true);
      },
      onNeedSwitch: () => {
        wasm.syncWasmToState(this.store.state, this.engine.db, BattleOutcome.NONE);
        this.openPartyScreen('battle-switch', { forced: wasm.isForcedSwitch() });
      },
      onBattleFinished: (outcome) => this.finishWasmBattle(wasm, outcome),
    });
    this.wasmStage.mount();
  }

  private finishWasmBattle(wasm: FireRedWasmEngine, outcome: BattleOutcome): void {
    wasm.syncWasmToState(this.store.state, this.engine.db, outcome);
    let msg = 'Battle finished!';
    if (outcome === BattleOutcome.WON) {
      let badgeMsg = '';
      if (this.wasmIsTrainerBattle && this.activeTrainerId) {
        this.store.markTrainerDefeated(this.activeTrainerId);
      }
      if (this.wasmIsTrainerBattle && this.activeTrainerRewardMoney > 0) {
        this.store.addMoney(this.activeTrainerRewardMoney);
        badgeMsg += ` +$${this.activeTrainerRewardMoney}`;
      }
      if (this.wasmIsTrainerBattle && this.activeTrainerBadgeId && this.store.earnBadge(this.activeTrainerBadgeId)) {
        const b = this.badges.find((x) => x.id === this.activeTrainerBadgeId);
        if (b) badgeMsg += ` Earned the ${b.name}!`;
      }
      msg = `Victory!${badgeMsg}`;
    } else if (outcome === BattleOutcome.CAUGHT) {
      msg = 'Gotcha! Caught a wild POKéMON!';
    } else if (outcome === BattleOutcome.RAN || outcome === BattleOutcome.PLAYER_TELEPORTED) {
      msg = 'Got away safely!';
    } else if (outcome === BattleOutcome.LOST) {
      this.store.healParty(false);
      msg = 'You scurried back to heal your team...';
    }
    this.wasmStage?.unmount();
    this.wasmStage = null;
    this.sound.wasmAudio.resumeAfterBattle();
    this.wasmLoading = false;
    this.wasmIsTrainerBattle = false;
    this.activeTrainerBadgeId = null;
    this.activeTrainerId = null;
    this.activeTrainerRewardMoney = 0;
    this.closeModal();
    this.battleOverlay.classList.remove('visible');
    this.callbacks.onBattleStateChanged(false);
    this.saveProgress();
    this.callbacks.onToast(msg, 2800);
  }

  public startWildEncounter(forcedSpecies?: string, forcedLevel?: number, terrain = 'grass'): void {
    if (this.isBattleActive) return;
    const rolled = forcedSpecies ? null : this.engine.rollWildEncounter();
    const targetSpecies = forcedSpecies ?? rolled?.species ?? 'pidgey';
    const targetLevel = forcedLevel ?? rolled?.level ?? 5;
    const enemySpeciesId = resolveSpeciesId(this.engine.db, targetSpecies);
    this.activeTrainerBadgeId = null;
    this.encounterTracker.applyBattleImmunity(20, this.store.activeLead);
    this.wasmLoading = true;
    this.sound.unlock();
    this.sound.playEncounterStart();
    this.callbacks.onBattleStateChanged(true);
    const transitionDone = this.playEncounterTransition();

    void Promise.all([this.getWasmEngine(), transitionDone])
      .then(([wasm]) => {
        this.battleOverlay.classList.add('visible');
        this.battleOverlay.innerHTML = '';
        this.wasmLoading = false;
        wasm.syncStateToWasm(this.store.state, this.engine.db);
        wasm.setEnemyMon(0, enemySpeciesId, targetLevel, rolled ? rolled.moves.map((m) => m.moveId) : []);
        wasm.startWildBattle(terrain);
        this.launchWasmStage(wasm, false);
      })
      .catch((err) => {
        this.battleOverlay.classList.add('visible');
        this.wasmLoading = false;
        console.error('[PokeGrid] FireRed WASM battle failed to load/start', err);
        const msg = err instanceof Error ? err.message : String(err);
        this.battleOverlay.innerHTML = `<div style="position:fixed;inset:0;display:flex;flex-direction:column;gap:12px;align-items:center;justify-content:center;background:#000;color:#f8f8f8;font:16px/1.4 monospace;z-index:60;padding:24px;text-align:center;"><div>FireRed WASM battle failed to start.</div><div style="font-size:12px;opacity:.85;max-width:720px;white-space:pre-wrap;">${msg}</div><button id="fr-wasm-fail-close" style="padding:10px 16px;font:inherit;">Close</button></div>`;
        this.battleOverlay.querySelector('#fr-wasm-fail-close')?.addEventListener('click', () => {
          this.battleOverlay.classList.remove('visible');
          this.battleOverlay.innerHTML = '';
          this.callbacks.onBattleStateChanged(false);
        });
      });
  }

  public startTrainerBattle(
    trainerSlug: string,
    terrain = 'building',
    badgeId?: string,
    npcId?: string,
    rewardMoney = 240
  ): void {
    if (this.isBattleActive) return;
    const trainerId = resolveTrainerId(trainerSlug, this.engine.db);
    this.activeTrainerBadgeId = badgeId ?? null;
    this.activeTrainerId = npcId ?? null;
    this.activeTrainerRewardMoney = rewardMoney;
    this.encounterTracker.applyBattleImmunity(20, this.store.activeLead);
    this.wasmLoading = true;
    this.sound.unlock();
    this.sound.playEncounterStart();
    this.callbacks.onBattleStateChanged(true);
    const transitionDone = this.playEncounterTransition();

    void Promise.all([this.getWasmEngine(), transitionDone])
      .then(([wasm]) => {
        this.battleOverlay.classList.add('visible');
        this.battleOverlay.innerHTML = '';
        this.wasmLoading = false;
        wasm.syncStateToWasm(this.store.state, this.engine.db);
        if (trainerId !== null) {
          wasm.startTrainerBattle(trainerId, terrain);
          this.launchWasmStage(wasm, true);
        } else {
          const fallbackTrainer = this.engine.db.trainers?.[trainerSlug];
          const first = fallbackTrainer?.party?.[0];
          const spId = first ? resolveSpeciesId(this.engine.db, first.species) : 25;
          wasm.setEnemyMon(0, spId, first?.level ?? 12, first?.moves ?? []);
          wasm.startWildBattle(terrain);
          this.launchWasmStage(wasm, false);
        }
      })
      .catch(() => {
        this.wasmLoading = false;
        const started = this.store.beginTrainerBattle(trainerSlug, terrain);
        if (!started) {
          this.startWildEncounter('pikachu', 12, terrain);
          return;
        }
        this.beginBattlePresentation(started.enemy, started.events ?? [], terrain);
      });
  }

  private beginBattlePresentation(enemy: MonInstance, events: BattleVisualEvent[], terrain: string): void {
    this.closeModal();
    this.closeDialogue();
    this.selectedMoveIdx = 0;

    const lead = this.store.activeLead;
    const owned =
      this.store.pokedexCaught.includes(enemy.species) ||
      this.party.some((m) => m.species === enemy.species);

    this.battleOverlay.classList.add('visible');
    this.callbacks.onBattleStateChanged(true);
    this.battleRenderer.mountStage(
      enemy,
      lead,
      owned,
      terrain,
      this.trainerProfile.gender,
      this.battleMessage
    );
    void this.playAndUnlock(events);
  }

  private async playAndUnlock(events: BattleVisualEvent[]): Promise<void> {
    this.isAnimatingBattle = true;
    this.battleMode = 'busy';
    this.battleRenderer.updateBottomPanel('busy', this.battleMessage, this.store.activeLead.moves, this.store.activeLead.name, this.selectedMoveIdx);
    await this.battleRenderer.playSequence(events);
    if (!this.store.battle) return;
    this.isAnimatingBattle = false;
    this.battleMode = 'root';
    const lead = this.store.activeLead;
    this.battleRenderer.syncMonReadout('player', lead);
    this.battleRenderer.syncMonReadout('enemy', this.store.battle.enemy);
    this.battleRenderer.updateBottomPanel('root', `What will ${lead.name} do?`, lead.moves, lead.name, this.selectedMoveIdx);
  }

  private handleBattleCommand(cmd: 'fight' | 'bag' | 'party' | 'run' | 'back'): void {
    if (this.isAnimatingBattle || !this.store.battle) return;
    const lead = this.store.activeLead;
    if (cmd === 'fight') {
      const field = this.store.battle.field;
      const usable = field ? getUsableMoveIndices(lead, field, 'player') : [0];
      if (usable.length === 0) {
        void this.runBattleTurn({ kind: 'move', moveIdx: -1 });
        return;
      }
      this.battleMode = 'fight';
      this.battleRenderer.updateBottomPanel('fight', '', lead.moves, lead.name, this.selectedMoveIdx);
    } else if (cmd === 'bag') {
      this.openBag(true);
    } else if (cmd === 'party') {
      this.openPartyScreen('battle-switch');
    } else if (cmd === 'back') {
      this.battleMode = 'root';
      this.battleRenderer.updateBottomPanel('root', `What will ${lead.name} do?`, lead.moves, lead.name, this.selectedMoveIdx);
    } else if (cmd === 'run') {
      void this.runBattleTurn({ kind: 'run' });
    }
  }

  private async handleBattleMove(idx: number): Promise<void> {
    if (this.isAnimatingBattle || !this.store.battle) return;
    this.selectedMoveIdx = idx;
    await this.runBattleTurn({ kind: 'move', moveIdx: idx });
  }

  private async runBattleTurn(action: Parameters<GameStore['executeBattleTurn']>[0]): Promise<void> {
    if (this.isAnimatingBattle || !this.store.battle) return;
    const res = this.store.executeBattleTurn(action);
    if (res.status === 'rejected') {
      this.callbacks.onToast(res.message, 2000);
      return;
    }

    this.isAnimatingBattle = true;
    this.battleMode = 'busy';
    this.battleRenderer.updateBottomPanel('busy', this.battleMessage, this.store.activeLead.moves, this.store.activeLead.name, this.selectedMoveIdx);

    await this.battleRenderer.playSequence(res.events);
    if (!this.store.battle) return;
    this.isAnimatingBattle = false;

    if (res.status === 'victory') {
      let badgeMsg = '';
      if (this.activeTrainerBadgeId && this.store.earnBadge(this.activeTrainerBadgeId)) {
        const b = this.badges.find((x) => x.id === this.activeTrainerBadgeId);
        if (b) badgeMsg = ` Earned the ${b.name}!`;
      }
      this.saveProgress();
      this.endBattle(`${res.message}${badgeMsg}`);
      return;
    }

    if (res.status === 'caught' || res.status === 'escaped') {
      this.saveProgress();
      this.endBattle(res.message);
      return;
    }

    if (res.status === 'whiteout') {
      this.store.healParty(false);
      this.saveProgress();
      this.endBattle(res.message);
      return;
    }

    if (res.status === 'forced-switch') {
      this.openPartyScreen('battle-switch', { forced: true });
      return;
    }

    const lead = this.store.activeLead;
    this.battleMode = 'root';
    this.battleRenderer.syncMonReadout('player', lead);
    this.battleRenderer.syncMonReadout('enemy', this.store.battle.enemy);
    this.battleRenderer.updateBottomPanel('root', `What will ${lead.name} do?`, lead.moves, lead.name, this.selectedMoveIdx);
    this.saveProgress();
  }

  private endBattle(msg?: string): void {
    this.wasmStage?.unmount();
    this.wasmStage = null;
    this.wasmIsTrainerBattle = false;
    this.battleRenderer.cancelAnimations();
    this.animations.clearAll();
    this.store.endBattle();
    this.closeModal();
    this.battleOverlay.classList.remove('visible');
    this.callbacks.onBattleStateChanged(false);
    if (msg) this.callbacks.onToast(msg, 2800);
  }
}
