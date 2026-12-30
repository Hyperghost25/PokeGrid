import { BattleSoundEngine } from './audio/soundEngine';
import jsQR from 'jsqr';
import { FireRedBgm } from './audio/fireredWasmAudio';
import { getUsableMoveIndices } from './core/battleAI';
import type { BattleVisualEvent } from './core/battleEvents';
import { isWildAllowedByRepel } from './core/overworld';
import {
  EncounterTriggerController,
  findZoneForTile,
  rollZoneEncounter,
  type EncounterOffer,
} from './core/encounters';
import { getExpForLevel, getExpProgressPct, getAuthenticTypeEffectiveness } from './core/stats';
import { FireRedEngine, type MonInstance } from './engine/fireredEngine';
import type { BakedCharacterOutput, SpriteBaker } from './spriteBaker';
import {
  createDefaultProfile,
  type StarterSlug,
  type TrainerProfile,
} from './trainerProfile';
import {
  SEM_ROAD_MAIN,
  SEM_ROAD_PATH,
  SEM_TALL_GRASS,
  SEM_WATER,
  type BuildingSpec,
  type Direction,
  type NpcSpec,
  type WorldData,
} from './types';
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
  boxSwapModalHtml,
  gymEntryModalHtml,
  gymLossModalHtml,
  helpModalHtml,
  leagueModalHtml,
  mapModalHtml,
  menuModalHtml,
  moveLearnModalHtml,
  partyModalHtml,
  pcBoxModalHtml,
  pvpMoveEffectivenessLabel,
  pvpNearbyModalHtml,
  pvpResultCardHtml,
  pvpTeamSelectModalHtml,
  summaryModalHtml,
  trainerModalHtml,
  type SummaryPage,
} from './presentation/hudTemplates';
import { GameStore } from './core/gameStore';
import { createInitialGameState, type BagInventory, type BadgeInfo, type GameState } from './core/gameState';
import { EVENT_CONFIG, getLevelCap } from './core/eventConfig';
import { getInitialOnboardingParams } from './core/onboarding';
import {
  GymTicketSync,
  findGymForBuilding,
  getGymLossHint,
  parseGymQrPayload,
  type ActiveGymTicket,
} from './core/gyms';
import {
  applyLearnedMove,
  collectUnlearnedLevelMoves,
  reconcilePostBattleProgression,
  type PendingMoveLearn,
  type PreBattleMonSnapshot,
} from './core/progression';
import {
  computeCampusMapPoints,
  computeNextStep,
  formatActionableError,
  triggerGameStuckReset,
  type NextStepResult,
} from './core/playerHud';
import {
  getPocketEntries as buildPocketEntries,
  itemDisplayName,
  type BagPocket,
  type BagEntry,
} from './core/inventory';
import { SaveSyncController } from './net/saveSync';
import { localStorageAdapter, type StorageAdapter } from './storage/browserStorage';
import type { RemotePlayerState } from './net/mpClient';
import type {
  ClientPvpAction,
  EventConfig,
  GymConfig,
  GymLossHint,
  LeagueMyState,
  LeaguePublicSnapshot,
  LeagueTeamPick,
  ServerMessage,
} from '../../shared/protocol';

export type { BagInventory, BadgeInfo } from './core/gameState';

export interface HudCallbacks {
  onToast: (msg: string, ms?: number) => void;
  onBattleStateChanged: (inBattle: boolean) => void;
  onEncounterOfferChanged?: (offer: EncounterOffer | null) => void;
  onInventoryChanged?: () => void;
  onOpenAdminFromCard?: () => void;
  onOpenCustomizer?: () => void;
  onTogglePocketMode?: () => void;
  isPocketModeActive?: () => boolean;
  getGpsLabel?: () => string;
  getEventCode?: () => string | null;
  onDisconnectForReset?: () => void;
}

type PartyContext = 'overworld' | 'bag-item' | 'battle-switch';
type ActiveModal =
  | 'party'
  | 'bag'
  | 'trainer'
  | 'summary'
  | 'pc'
  | 'move-learn'
  | 'box-swap'
  | 'gym-entry'
  | 'gym-loss'
  | 'pvp-nearby'
  | 'pvp-team'
  | 'league'
  | 'menu'
  | 'map'
  | 'help'
  | null;

interface LeagueSenders {
  sendCheckin: (code: string) => void;
  sendTeam: (picks: LeagueTeamPick[]) => void;
  isOnline: () => boolean;
}

interface PvpSenders {
  sendChallenge: (targetPlayerId: string) => void;
  sendReply: (challengeId: string, accept: boolean) => void;
  sendTeam: (matchId: string, partyIdx: number[]) => void;
  sendAction: (matchId: string, turn: number, action: ClientPvpAction) => void;
  sendSwitch: (matchId: string, partyIdx: number) => void;
  isOnline: () => boolean;
  getRemotePlayers: () => RemotePlayerState[];
  getPlayerPos: () => { row: number; col: number };
}

interface ActivePvpBattleState {
  matchId: string;
  opponentName: string;
  myTeam: MonInstance[];
  activeIdx: number;
  oppActive: MonInstance;
  turn: number;
  deadlineAt: number | null;
  reconnectDeadlineAt: number | null;
  paused: boolean;
  statusBanner: string | null;
  waiting: boolean;
  animating: boolean;
  needSwitch: boolean;
  oppNeedsSwitch: boolean;
  mode: 'moves' | 'switch';
  confirmingForfeit: boolean;
  weather: string;
  message: string;
  finished: boolean;
}

interface ActivePvpTeamSelectState {
  matchId: string;
  opponentName: string;
  requiredCount: number;
  team: MonInstance[];
  battleLevel: number;
  deadlineAt: number;
  selected: number[];
  waiting: boolean;
}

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
  private readonly saveSync: SaveSyncController;
  private syncSender: ((version: number, state: GameState) => void) | null = null;
  private readonly encounters: EncounterTriggerController;
  private readonly gymSync: GymTicketSync;
  private gymEnterSender: ((code: string) => void) | null = null;
  private gymResultSender: ((ticketId: string, won: boolean) => void) | null = null;
  private gymOnlineChecker: (() => boolean) | null = null;
  private activeGymModalConfig: GymConfig | null = null;
  private activeGymLossView: { hint: GymLossHint; cooldownUntilMs: number } | null = null;
  private activeGymTicket: ActiveGymTicket | null = null;
  private lastSentGymTicketId: string | null = null;
  private gymCooldowns: Record<string, number> = {};
  private serverClockOffsetMs = 0;
  private gymRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private qrStream: MediaStream | null = null;
  private qrRafId: number | null = null;
  private pendingBoxSwapIdx: number | null = null;
  private lastPlayerRow = 0;
  private lastPlayerCol = 0;
  private lastPlayerFacing: Direction = 'down';
  private mapWorld: Pick<WorldData, 'width' | 'height' | 'grid' | 'buildings' | 'gps'> | null = null;
  private playerPoseGetter: (() => { row: number; col: number; facing: Direction; cameraYawRad: number }) | null = null;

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
  private bakedBackDataUrl: string | null = null;
  private spriteBaker: SpriteBaker | null = null;

  public setSpriteBaker(baker: SpriteBaker): void {
    this.spriteBaker = baker;
  }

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

  private selectedMoveIdx = 0;
  private isAnimatingBattle = false;
  private activeTrainerBadgeId: string | null = null;
  private activeTrainerId: string | null = null;
  private activeTrainerIsGym = false;
  private eventConfig: EventConfig = EVENT_CONFIG;
  private preBattleSnapshots: PreBattleMonSnapshot[] = [];
  private pendingMoveLearns: PendingMoveLearn[] = [];
  private wasmEnginePromise: Promise<FireRedWasmEngine> | null = null;
  private wasmStage: WasmBattleStage | null = null;
  private wasmLoading = false;
  private wasmIsTrainerBattle = false;
  private eventPaused = false;
  private eventPauseReason: string | null = null;
  private pendingBattleFinishedCb: ((outcome: BattleOutcome) => void) | null = null;
  private pvpSenders: PvpSenders | null = null;
  private pvpBattle: ActivePvpBattleState | null = null;
  private pvpTeamSelect: ActivePvpTeamSelectState | null = null;
  private pvpPendingChallengeId: string | null = null;
  private pvpStatusText: string | null = null;
  private pvpCountdownTimer: ReturnType<typeof setInterval> | null = null;
  private leagueSenders: LeagueSenders | null = null;
  private leagueSnapshot: LeaguePublicSnapshot | null = null;
  private leagueMyState: LeagueMyState | null = null;
  private leagueSelectedPicks: LeagueTeamPick[] = [];
  private leagueStatusText: string | null = null;

  private get isBattleActive(): boolean {
    return Boolean(this.wasmLoading || this.wasmStage || this.battleEnemy || this.pvpBattle);
  }

  constructor(
    rootContainer: HTMLElement,
    private readonly engine: FireRedEngine,
    private readonly callbacks: HudCallbacks,
    scheduler?: Scheduler,
    storage: StorageAdapter = localStorageAdapter
  ) {
    this.store = new GameStore(createDefaultProfile({ hasCompletedOnboarding: true }), engine.db, engine.rng);
    this.encounters = new EncounterTriggerController({ db: engine.db, rng: engine.rng });
    this.gymSync = new GymTicketSync(storage, EVENT_CONFIG.gymMinBattleSec ?? 45);
    this.saveSync = new SaveSyncController({
      storage,
      sendSync: (version, state) => this.syncSender?.(version, state),
      onHydrate: (state, _version, message) => {
        this.store.hydrate(state);
        this.callbacks.onInventoryChanged?.();
        if (message) this.callbacks.onToast(message, 2400);
      },
    });
    const saved = this.saveSync.getInitialState();
    if (saved) {
      this.store.hydrate(saved);
    }

    this.animations = new AnimationQueue(scheduler);
    this.layer = document.createElement('div');
    this.layer.className = 'firered-hud-layer';
    this.layer.innerHTML = `
      <div class="fr-zone-banner" id="fr-zone-banner" style="display:none;">
        <div class="fr-zone-title" id="fr-zone-title">CAMPUS</div>
        <div class="fr-zone-sub" id="fr-zone-sub"></div>
      </div>

      <nav class="fr-mobile-dock" aria-label="Overworld Menu">
        <button type="button" class="fr-icon-btn" id="fr-btn-party" aria-label="Team">
          <img src="/assets/ui/v2/ui_btn_party.png" alt="" />
          <span>TEAM</span>
        </button>
        <button type="button" class="fr-icon-btn" id="fr-btn-bag" aria-label="Bag">
          <img src="/assets/ui/v2/ui_btn_bag.png" alt="" />
          <span>BAG</span>
        </button>
        <button type="button" class="fr-icon-btn" id="fr-btn-map" aria-label="Map">
          <img src="/assets/ui/v2/ui_btn_compass.png" alt="" />
          <span>MAP</span>
        </button>
        <button type="button" class="fr-icon-btn" id="fr-btn-pvp" aria-label="Nearby players">
          <img src="/assets/ui/ui_badge_spark.png" alt="" />
          <span>NEARBY</span>
        </button>
        <button type="button" class="fr-icon-btn" id="fr-btn-menu" aria-label="Menu">
          <img src="/assets/ui/v2/ui_btn_trainer.png" alt="" />
          <span>MENU</span>
        </button>
      </nav>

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
      onPvpSwitchClick: (partyIdx) => this.handlePvpSwitchClick(partyIdx),
      onPvpModeChange: (mode) => this.handlePvpModeChange(mode),
      onPvpForfeitRequest: () => {
        if (!this.pvpBattle || this.pvpBattle.finished) return;
        this.pvpBattle.confirmingForfeit = true;
        this.renderPvpBottomPanel();
      },
      onPvpForfeitCancel: () => {
        if (!this.pvpBattle) return;
        this.pvpBattle.confirmingForfeit = false;
        this.renderPvpBottomPanel();
      },
      onPvpForfeitConfirm: () => this.handlePvpForfeitConfirm(),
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
    this.layer.querySelector('#fr-btn-map')!.addEventListener('click', () => {
      this.sound.playSfx('ui_confirm');
      this.openMapPanel();
    });
    this.layer.querySelector('#fr-btn-pvp')!.addEventListener('click', () => {
      this.sound.playSfx('ui_confirm');
      this.openPvpPanel();
    });
    this.layer.querySelector('#fr-btn-menu')!.addEventListener('click', () => {
      this.sound.playSfx('ui_confirm');
      this.openMenuPanel();
    });
    this.modalOverlay.addEventListener('click', (e) => {
      if (e.target === this.modalOverlay && !this.forcedBattleSwitch && this.activeModal !== 'pvp-team') {
        this.closeModal();
      }
    });
  }

  public setSaveSyncSender(sender: (version: number, state: GameState) => void): void {
    this.syncSender = sender;
  }

  public setEventConfig(config: EventConfig): void {
    this.eventConfig = config;
    this.encounters.setConfig(config);
  }

  public getEventConfig(): EventConfig {
    return this.eventConfig;
  }

  public setEventPaused(paused: boolean, reason: string | null = null): void {
    this.eventPaused = paused;
    this.eventPauseReason = paused ? reason : null;
  }

  public resetNewGameForOnboarding(profile: TrainerProfile, lateJoiner: boolean): void {
    const params = getInitialOnboardingParams(lateJoiner, this.eventConfig);
    const fresh = createInitialGameState(profile, this.engine.db, this.engine.rng, params);
    this.store.hydrate(fresh);
    this.commitSave();
    this.callbacks.onInventoryChanged?.();
  }

  public handleBadgeRevoked(msg: {
    gymId: string;
    badgeId: string;
    total: number;
    qualified: boolean;
  }): void {
    const badge = this.badges.find((b) => b.id === msg.badgeId || b.id === msg.gymId);
    if (badge) badge.earned = false;
    this.commitSave();
    this.callbacks.onInventoryChanged?.();
    this.callbacks.onToast(`Badge updated by organiser (${msg.total} badges).`, 2800);
    if (this.activeModal === 'trainer') this.renderModal();
  }

  public setGymSenders(
    sendEnter: (code: string) => void,
    sendResult: (ticketId: string, won: boolean) => void,
    isOnline: () => boolean
  ): void {
    this.gymEnterSender = sendEnter;
    this.gymResultSender = sendResult;
    this.gymOnlineChecker = isOnline;
  }

  public setPvpSenders(senders: PvpSenders): void {
    this.pvpSenders = senders;
  }

  public setLeagueSenders(senders: LeagueSenders): void {
    this.leagueSenders = senders;
  }

  public openLeaguePanel(): void {
    if (this.isBattleActive) return;
    this.closeDialogue();
    this.leagueStatusText = null;
    this.activeModal = 'league';
    this.modalOverlay.classList.add('visible');
    this.renderModal();
    this.startPvpCountdownTimer();
  }

  public handleLeagueUpdate(msg: {
    bracket: LeaguePublicSnapshot;
    myMatch: LeagueMyState;
    roundEndsAt: number | null;
  }): void {
    const prevNotice = this.leagueMyState?.notice ?? null;
    this.leagueSnapshot = msg.bracket;
    this.leagueMyState = msg.myMatch;
    if (msg.myMatch.teamLocked || msg.bracket.phase !== 'team_select') {
      this.leagueSelectedPicks = [];
    }
    if (msg.myMatch.notice && msg.myMatch.notice !== prevNotice) {
      this.callbacks.onToast(msg.myMatch.notice, 3800);
    }
    if (this.activeModal === 'league') {
      this.renderModal();
    }
  }

  public setServerClockOffset(serverNow: number): void {
    this.serverClockOffsetMs = serverNow - Date.now();
  }

  private getServerNow(): number {
    return Date.now() + this.serverClockOffsetMs;
  }

  public syncGymCooldowns(cooldowns: Record<string, number>): void {
    this.gymCooldowns = { ...cooldowns };
  }

  public getGymForBuilding(buildingId: number): GymConfig | null {
    return findGymForBuilding(buildingId, this.eventConfig.gyms);
  }

  public flushPendingGymResults(): void {
    if (this.gymRetryTimer !== null) {
      clearTimeout(this.gymRetryTimer);
      this.gymRetryTimer = null;
    }
    const online = this.gymOnlineChecker ? this.gymOnlineChecker() : false;
    if (!online || !this.gymResultSender) return;
    const nowMs = this.getServerNow();
    const pending = this.gymSync.getPendingResults();
    let nextWaitMs: number | null = null;
    for (const r of pending) {
      if (nowMs >= r.sendAfterMs) {
        this.lastSentGymTicketId = r.ticketId;
        this.gymResultSender(r.ticketId, r.won);
      } else {
        const wait = r.sendAfterMs - nowMs;
        nextWaitMs = nextWaitMs === null ? wait : Math.min(nextWaitMs, wait);
      }
    }
    if (nextWaitMs !== null) {
      this.gymRetryTimer = setTimeout(() => {
        this.gymRetryTimer = null;
        this.flushPendingGymResults();
      }, Math.min(nextWaitMs + 250, 60_000));
    }
  }

  public handleGymTicket(ticket: ActiveGymTicket): void {
    this.stopQrScan();
    if (this.activeModal === 'gym-entry') {
      this.closeModal();
    }
    this.startGymBattle(ticket);
  }

  public handleGymDenied(reason: string): void {
    if (this.activeModal === 'gym-entry') {
      const errEl = this.modalBody.querySelector('#pg-gym-error');
      if (errEl) errEl.textContent = reason;
      const submitBtn = this.modalBody.querySelector<HTMLButtonElement>('#pg-gym-submit');
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = 'ENTER GYM';
      }
    }
    this.callbacks.onToast(reason, 2800);
  }

  public handleBadgeGranted(msg: {
    gymId: string;
    badgeId: string;
    total: number;
    qualified: boolean;
    qualifiedAt: number | null;
  }): void {
    for (const r of this.gymSync.getPendingResults()) {
      if (r.gymId === msg.gymId && r.won) {
        this.gymSync.ackResult(r.ticketId);
      }
    }
    this.store.earnBadge(msg.badgeId);
    delete this.gymCooldowns[msg.gymId];
    this.commitSave();
    this.callbacks.onInventoryChanged?.();
    const badge = this.badges.find((b) => b.id === msg.badgeId);
    const label = badge ? badge.name : msg.badgeId;
    const qualSuffix =
      msg.qualified && msg.total === (this.eventConfig.badgesRequired ?? 4)
        ? ' You qualified for the League!'
        : '';
    this.callbacks.onToast(`Earned the ${label}! (${msg.total} badges)${qualSuffix}`, 3600);
  }

  public handleGymLossRecorded(msg: {
    gymId: string;
    badgeId: string;
    cooldownUntil: number;
    hint: GymLossHint;
  }): void {
    for (const r of this.gymSync.getPendingResults()) {
      if (r.gymId === msg.gymId && !r.won) {
        this.gymSync.ackResult(r.ticketId);
      }
    }
    this.gymCooldowns[msg.gymId] = msg.cooldownUntil;
    const cdSec = Math.max(0, Math.ceil((msg.cooldownUntil - this.getServerNow()) / 1000));
    if (this.activeModal === 'gym-loss' && this.activeGymLossView?.hint.gymId === msg.gymId) {
      this.activeGymLossView.cooldownUntilMs = msg.cooldownUntil;
      const cdEl = this.modalBody.querySelector('#pg-gym-loss-cd');
      if (cdEl) {
        const mins = Math.floor(cdSec / 60);
        const secs = cdSec % 60;
        cdEl.textContent = cdSec > 0 ? `${mins}:${String(secs).padStart(2, '0')}` : 'none';
      }
      return;
    }
    this.activeGymLossView = { hint: msg.hint, cooldownUntilMs: msg.cooldownUntil };
    if (!this.isBattleActive) {
      this.activeModal = 'gym-loss';
      this.modalOverlay.classList.add('visible');
      this.renderModal();
    }
  }

  public handleGymError(code: string, message: string): void {
    if (code === 'battle_too_short') {
      if (this.lastSentGymTicketId) {
        this.gymSync.deferResult(this.lastSentGymTicketId, this.getServerNow() + 5000);
      }
      if (this.gymRetryTimer === null) {
        this.gymRetryTimer = setTimeout(() => {
          this.gymRetryTimer = null;
          this.flushPendingGymResults();
        }, 5000);
      }
      return;
    }
    if (
      code === 'ticket_invalid' ||
      code === 'ticket_not_owned' ||
      code === 'ticket_used' ||
      code === 'ticket_expired' ||
      code === 'badge_already_held'
    ) {
      if (this.lastSentGymTicketId) {
        this.gymSync.ackResult(this.lastSentGymTicketId);
      }
    }
    this.callbacks.onToast(message, 2800);
  }

  private stopQrScan(): void {
    if (this.qrRafId !== null) {
      cancelAnimationFrame(this.qrRafId);
      this.qrRafId = null;
    }
    if (this.qrStream) {
      for (const track of this.qrStream.getTracks()) {
        track.stop();
      }
      this.qrStream = null;
    }
  }

  private startQrScan(): void {
    this.stopQrScan();
    const errEl = this.modalBody.querySelector('#pg-gym-error');
    const wrap = this.modalBody.querySelector<HTMLElement>('#pg-gym-qr-wrap');
    const video = this.modalBody.querySelector<HTMLVideoElement>('#pg-gym-qr-video');
    if (!wrap || !video) return;
    if (errEl) errEl.textContent = '';
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      if (errEl) errEl.textContent = 'Camera is unavailable on this device, so type the printed gym code below.';
      return;
    }
    if (errEl) errEl.textContent = '';
    void navigator.mediaDevices
      .getUserMedia({ video: { facingMode: 'environment' } })
      .then((stream) => {
        if (this.activeModal !== 'gym-entry') {
          for (const t of stream.getTracks()) t.stop();
          return;
        }
        this.qrStream = stream;
        video.srcObject = stream;
        wrap.style.display = 'flex';
        void video.play().catch(() => {});
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        const scanFrame = () => {
          if (!this.qrStream || this.activeModal !== 'gym-entry') return;
          if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0 && ctx) {
            canvas.width = video.videoWidth;
            canvas.height = video.videoHeight;
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
            const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
            const decoded = jsQR(img.data, img.width, img.height);
            if (decoded?.data) {
              const code = parseGymQrPayload(decoded.data);
              this.stopQrScan();
              wrap.style.display = 'none';
              if (code) {
                this.submitGymCode(code);
                return;
              }
            }
          }
          this.qrRafId = requestAnimationFrame(scanFrame);
        };
        this.qrRafId = requestAnimationFrame(scanFrame);
      })
      .catch(() => {
        if (errEl) errEl.textContent = 'Camera permission was blocked, so type the printed gym code below.';
      });
  }

  private submitGymCode(rawCode: string): void {
    const code = parseGymQrPayload(rawCode);
    const errEl = this.modalBody.querySelector('#pg-gym-error');
    if (!code) {
      if (errEl) errEl.textContent = 'That gym code is not valid, so enter the code on the gym poster.';
      return;
    }
    const online = this.gymOnlineChecker ? this.gymOnlineChecker() : false;
    if (!online || !this.gymEnterSender) {
      if (errEl) errEl.textContent = 'You are offline, so wait to reconnect before entering a gym.';
      return;
    }
    if (errEl) errEl.textContent = '';
    const submitBtn = this.modalBody.querySelector<HTMLButtonElement>('#pg-gym-submit');
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = 'CHECKING...';
    }
    this.gymEnterSender(code);
  }

  private getCurrentLevelCap(): number {
    return getLevelCap(this.store.badges, this.eventConfig.levelCaps);
  }

  private getHighestPartyLevel(): number {
    return this.store.party.reduce((max, m) => Math.max(max, m.level), 1);
  }

  private playEncounterAlert(): void {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try {
        navigator.vibrate([120, 60, 120]);
      } catch {
        // Ignore vibration permission errors
      }
    }
    this.sound.playSfx('encounter_alert');
    if (typeof document !== 'undefined') {
      const flash = document.createElement('div');
      flash.className = 'pg-encounter-flash';
      document.body.appendChild(flash);
      window.setTimeout(() => flash.remove(), 450);
    }
  }

  private emitEncounterOffer(offer: EncounterOffer): void {
    this.playEncounterAlert();
    this.callbacks.onEncounterOfferChanged?.(offer);
  }

  public handleManualStepEncounter(row: number, col: number, sem: number, nowMs = Date.now()): EncounterOffer | null {
    this.lastPlayerRow = row;
    this.lastPlayerCol = col;
    if (this.isOverlayOpen()) return null;
    const offer = this.encounters.onManualStep({
      row,
      col,
      sem,
      nowMs,
      highestPartyLevel: this.getHighestPartyLevel(),
      levelCap: this.getCurrentLevelCap(),
      isAllowedByRepel: (lv) => isWildAllowedByRepel(this.store.party, lv, this.store.repelSteps),
    });
    if (offer) this.emitEncounterOffer(offer);
    return offer;
  }

  public handleGpsMoveEncounter(
    row: number,
    col: number,
    distanceM: number,
    onOrNextToGrass: boolean,
    nowMs = Date.now()
  ): EncounterOffer | null {
    this.lastPlayerRow = row;
    this.lastPlayerCol = col;
    if (this.isOverlayOpen()) return null;
    const offer = this.encounters.onGpsMove({
      row,
      col,
      distanceM,
      onOrNextToGrass,
      nowMs,
      highestPartyLevel: this.getHighestPartyLevel(),
      levelCap: this.getCurrentLevelCap(),
      isAllowedByRepel: (lv) => isWildAllowedByRepel(this.store.party, lv, this.store.repelSteps),
    });
    if (offer) this.emitEncounterOffer(offer);
    return offer;
  }

  public tickEncounters(nowMs = Date.now()): void {
    if (this.encounters.tick(nowMs)) {
      this.callbacks.onEncounterOfferChanged?.(null);
      this.callbacks.onToast('The wild creature slipped away, so keep walking near tall grass.', 2200);
    }
  }

  public acceptPendingEncounter(nowMs = Date.now()): boolean {
    if (this.isBattleActive) return false;
    const offer = this.encounters.acceptPendingOffer(nowMs);
    this.callbacks.onEncounterOfferChanged?.(null);
    if (!offer) {
      this.callbacks.onToast('That wild creature is gone, so keep walking near tall grass.', 2000);
      return false;
    }
    this.startWildEncounter(offer.species, offer.level, offer.terrain, offer.moves);
    return true;
  }

  private openBoxSwap(boxIdx: number): void {
    if (!this.store.pcBox[boxIdx]) return;
    this.pendingBoxSwapIdx = boxIdx;
    this.activeModal = 'box-swap';
    this.modalOverlay.classList.add('visible');
    this.renderModal();
  }

  private snapshotPreBattleMons(): void {
    this.preBattleSnapshots = this.store.party.map((m) => ({
      species: m.species,
      level: m.level,
      exp: m.exp,
      moveIds: m.moves.map((mv) => mv.moveId),
    }));
  }

  private advancePendingMoveLearn(): void {
    if (this.pendingMoveLearns.length === 0) {
      this.closeModal();
      return;
    }
    this.activeModal = 'move-learn';
    this.modalOverlay.classList.add('visible');
    this.renderModal();
  }

  public commitSave(): void {
    this.store.state.bag.capsules.master_ball = 0;
    if ('master_ball' in this.store.state.bag.items) {
      this.store.state.bag.items.master_ball = 0;
    }
    this.saveSync.commit(this.store.state);
  }

  public applyServerState(state: GameState, version: number, message?: string): void {
    this.saveSync.setInBattle(this.isBattleActive);
    this.saveSync.applyServerState(state, version, message);
  }

  public handleAuthOkSave(serverVersion: number, serverState: GameState | null): void {
    this.saveSync.setInBattle(this.isBattleActive);
    this.saveSync.onAuthOk(serverVersion, serverState);
  }

  public handleSaveOk(version: number): void {
    this.saveSync.onSaveOk(version);
  }

  public handleSaveConflict(serverVersion: number, serverState: GameState | null): void {
    this.saveSync.setInBattle(this.isBattleActive);
    this.saveSync.onSaveConflict(serverVersion, serverState);
  }

  public handleSaveRejected(): void {
    this.saveSync.onSaveRejected();
  }

  public openPvpPanel(): void {
    if (this.isBattleActive) return;
    this.closeDialogue();
    this.pvpStatusText = null;
    this.activeModal = 'pvp-nearby';
    this.modalOverlay.classList.add('visible');
    this.renderModal();
  }

  public handleRemotePlayersChanged(): void {
    if (this.activeModal === 'pvp-nearby') {
      this.renderModal();
    }
  }

  public handlePvpInvite(fromName: string, challengeId: string, expiresAt?: number): void {
    if (this.isBattleActive) {
      this.pvpSenders?.sendReply(challengeId, false);
      return;
    }
    this.pvpPendingChallengeId = challengeId;
    const remSec = expiresAt ? Math.max(1, Math.ceil((expiresAt - this.getServerNow()) / 1000)) : 20;
    this.showDialogue(`${fromName} challenged you to a Lv.30 PvP Battle! (${remSec}s to accept)`, [
      {
        label: 'Accept Duel!',
        primary: true,
        onClick: () => {
          this.pvpPendingChallengeId = null;
          this.closeDialogue();
          this.pvpSenders?.sendReply(challengeId, true);
        },
      },
      {
        label: 'Decline',
        onClick: () => {
          this.pvpPendingChallengeId = null;
          this.closeDialogue();
          this.pvpSenders?.sendReply(challengeId, false);
        },
      },
    ]);
  }

  private clearPvpCountdownTimer(): void {
    if (this.pvpCountdownTimer !== null) {
      clearInterval(this.pvpCountdownTimer);
      this.pvpCountdownTimer = null;
    }
  }

  private startPvpCountdownTimer(): void {
    this.clearPvpCountdownTimer();
    this.pvpCountdownTimer = setInterval(() => {
      const nowMs = this.getServerNow();
      if (this.activeModal === 'pvp-team' && this.pvpTeamSelect) {
        const el = this.modalBody.querySelector('.pg-pvp-timer');
        if (el) el.textContent = `${Math.max(0, Math.ceil((this.pvpTeamSelect.deadlineAt - nowMs) / 1000))}s`;
        return;
      }
      if (this.activeModal === 'league' && this.leagueSnapshot) {
        const el = this.modalBody.querySelector('.pg-league-timer');
        if (el) {
          if (this.leagueSnapshot.paused) {
            el.textContent = 'PAUSED';
          } else if (this.leagueSnapshot.roundEndsAt === null) {
            el.textContent = '--:--';
          } else {
            const sec = Math.max(0, Math.ceil((this.leagueSnapshot.roundEndsAt - nowMs) / 1000));
            el.textContent = `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
          }
        }
        return;
      }
      if (this.pvpBattle && !this.pvpBattle.finished) {
        const target = this.pvpBattle.paused ? this.pvpBattle.reconnectDeadlineAt : this.pvpBattle.deadlineAt;
        const sec = target ? Math.max(0, Math.ceil((target - nowMs) / 1000)) : 0;
        this.battleRenderer.updatePvpCountdown(sec);
      }
    }, 250);
  }

  public handlePvpTeamSelect(msg: Extract<ServerMessage, { type: 'pvp_team_select' }>): void {
    this.pvpPendingChallengeId = null;
    this.closeDialogue();
    this.pvpTeamSelect = {
      matchId: msg.matchId,
      opponentName: msg.opponentName,
      requiredCount: msg.requiredCount,
      team: msg.team as MonInstance[],
      battleLevel: msg.battleLevel,
      deadlineAt: msg.deadlineAt,
      selected: [],
      waiting: Boolean(msg.waitingForOpponent),
    };
    this.activeModal = 'pvp-team';
    this.modalOverlay.classList.add('visible');
    this.renderModal();
    this.startPvpCountdownTimer();
  }

  public handlePvpMatchStart(msg: Extract<ServerMessage, { type: 'match_start' }>): void {
    this.pvpPendingChallengeId = null;
    this.pvpTeamSelect = null;
    this.closeDialogue();
    this.closeModal();

    const myTeam = msg.myTeam as MonInstance[];
    const activeIdx = msg.activeIdx ?? 0;
    const myActive = myTeam[activeIdx] ?? myTeam[0];
    const oppActive = msg.oppActive as MonInstance;
    if (!myActive || !oppActive) return;

    const statusBanner = msg.opponentDisconnected
      ? 'Opponent disconnected — waiting up to 60s to reconnect...'
      : msg.waitingForOpponent
        ? 'Waiting for opponent...'
        : msg.oppNeedsSwitch && !msg.myNeedsSwitch
          ? 'Waiting for opponent to send out a Pokémon...'
          : null;

    this.pvpBattle = {
      matchId: msg.matchId,
      opponentName: msg.oppName ?? 'Opponent',
      myTeam,
      activeIdx,
      oppActive,
      turn: msg.turn ?? 1,
      deadlineAt: msg.deadlineAt ?? null,
      reconnectDeadlineAt: msg.reconnectDeadlineAt ?? null,
      paused: Boolean(msg.opponentDisconnected),
      statusBanner,
      waiting: Boolean(msg.waitingForOpponent || (msg.oppNeedsSwitch && !msg.myNeedsSwitch)),
      animating: false,
      needSwitch: Boolean(msg.myNeedsSwitch),
      oppNeedsSwitch: Boolean(msg.oppNeedsSwitch),
      mode: msg.myNeedsSwitch ? 'switch' : 'moves',
      confirmingForfeit: false,
      weather: msg.weather ?? 'none',
      message: msg.myNeedsSwitch ? 'Choose your next Pokémon!' : `What will ${myActive.name} do?`,
      finished: false,
    };

    this.sound.wasmAudio.pauseForBattle();
    this.saveSync.setInBattle(true);
    this.callbacks.onBattleStateChanged(true);
    this.battleOverlay.classList.add('visible');

    const playerBackUrl =
      this.bakedBackDataUrl ?? this.spriteBaker?.bakeCharacterAssets(this.trainerProfile).backDataUrl;
    const oppProfile =
      msg.oppProfile && typeof msg.oppProfile === 'object'
        ? ({ ...createDefaultProfile(), ...(msg.oppProfile as Partial<TrainerProfile>) } as TrainerProfile)
        : null;
    const enemyFrontUrl =
      oppProfile && this.spriteBaker
        ? this.spriteBaker.bakeCharacterAssets(oppProfile).frontDataUrl
        : undefined;

    this.battleRenderer.mountStage(
      oppActive,
      myActive,
      false,
      'building',
      this.trainerProfile.gender,
      msg.resumed
        ? `Resumed match vs ${this.pvpBattle.opponentName}!`
        : `${this.pvpBattle.opponentName} sent out ${oppActive.name}!`,
      {
        playerBackUrl,
        enemyFrontUrl,
      }
    );
    this.battleRenderer.syncMonReadout('player', myActive);
    this.battleRenderer.syncMonReadout('enemy', oppActive);
    this.renderPvpBottomPanel();
    this.startPvpCountdownTimer();
  }

  public async handlePvpTurnResult(msg: Extract<ServerMessage, { type: 'turn_result' }>): Promise<void> {
    const pb = this.pvpBattle;
    if (!pb || pb.matchId !== msg.matchId) return;

    pb.animating = true;
    pb.waiting = false;
    pb.confirmingForfeit = false;
    pb.statusBanner = null;
    this.renderPvpBottomPanel();

    const seq =
      msg.visualEvents && msg.visualEvents.length > 0
        ? msg.visualEvents
        : msg.events.map((text) => ({ type: 'message' as const, text }));
    if (seq.length > 0) {
      await this.battleRenderer.playSequence(seq);
    }
    if (!this.pvpBattle || this.pvpBattle.matchId !== msg.matchId) return;

    pb.animating = false;
    if (Array.isArray(msg.myTeam)) pb.myTeam = msg.myTeam as MonInstance[];
    if (typeof msg.activeIdx === 'number') pb.activeIdx = msg.activeIdx;
    const myActive = (msg.myActive as MonInstance | undefined) ?? pb.myTeam[pb.activeIdx];
    const oppActive = msg.oppActive as MonInstance;
    if (myActive && pb.myTeam[pb.activeIdx]) pb.myTeam[pb.activeIdx] = myActive;
    if (oppActive) pb.oppActive = oppActive;
    if (msg.weather) pb.weather = msg.weather;

    if (myActive) this.battleRenderer.syncMonReadout('player', myActive);
    if (oppActive) this.battleRenderer.syncMonReadout('enemy', oppActive);

    if (msg.winner !== null) {
      pb.finished = true;
      this.clearPvpCountdownTimer();
      this.showPvpResultScreen(msg.winner, pb.opponentName, msg.events, msg.reason);
      return;
    }

    pb.turn = msg.nextTurn ?? msg.turn + 1;
    pb.deadlineAt = msg.deadlineAt ?? null;
    pb.needSwitch = msg.needSwitch;
    pb.oppNeedsSwitch = Boolean(msg.oppNeedsSwitch);
    pb.mode = pb.needSwitch ? 'switch' : 'moves';
    pb.waiting = !pb.needSwitch && pb.oppNeedsSwitch;
    pb.statusBanner = pb.waiting ? 'Waiting for opponent to send out a Pokémon...' : null;
    pb.message = pb.needSwitch
      ? 'Choose your next Pokémon!'
      : myActive
        ? `What will ${myActive.name} do?`
        : 'Choose your move!';
    this.renderPvpBottomPanel();
  }

  public async handlePvpSwitchUpdate(msg: Extract<ServerMessage, { type: 'pvp_switch_update' }>): Promise<void> {
    const pb = this.pvpBattle;
    if (!pb || pb.matchId !== msg.matchId) return;

    pb.animating = true;
    this.renderPvpBottomPanel();

    const seq =
      msg.visualEvents && msg.visualEvents.length > 0
        ? msg.visualEvents
        : msg.events.map((text) => ({ type: 'message' as const, text }));
    if (seq.length > 0) {
      await this.battleRenderer.playSequence(seq);
    }
    if (!this.pvpBattle || this.pvpBattle.matchId !== msg.matchId) return;

    pb.animating = false;
    pb.myTeam = msg.myTeam as MonInstance[];
    pb.activeIdx = msg.activeIdx;
    pb.oppActive = msg.oppActive as MonInstance;
    pb.needSwitch = msg.myNeedsSwitch;
    pb.oppNeedsSwitch = msg.oppNeedsSwitch;
    pb.turn = msg.turn;
    pb.deadlineAt = msg.deadlineAt;
    const myActive = pb.myTeam[pb.activeIdx];
    if (myActive) this.battleRenderer.syncMonReadout('player', myActive);
    this.battleRenderer.syncMonReadout('enemy', pb.oppActive);

    if (msg.winner) {
      pb.finished = true;
      this.clearPvpCountdownTimer();
      this.showPvpResultScreen(msg.winner, pb.opponentName, msg.events);
      return;
    }

    pb.mode = pb.needSwitch ? 'switch' : 'moves';
    pb.waiting = !pb.needSwitch && pb.oppNeedsSwitch;
    pb.statusBanner = pb.waiting ? 'Waiting for opponent to send out a Pokémon...' : null;
    pb.message = pb.needSwitch
      ? 'Choose your next Pokémon!'
      : myActive
        ? `What will ${myActive.name} do?`
        : 'Choose your move!';
    this.renderPvpBottomPanel();
  }

  public handlePvpState(msg: Extract<ServerMessage, { type: 'pvp_state' }>): void {
    if (msg.status === 'cancelled') {
      if (this.pvpPendingChallengeId === msg.matchId) {
        this.pvpPendingChallengeId = null;
        this.closeDialogue();
      }
      if (this.pvpTeamSelect?.matchId === msg.matchId) {
        this.pvpTeamSelect = null;
        this.clearPvpCountdownTimer();
        if (this.activeModal === 'pvp-team') this.closeModal();
      }
      if (this.activeModal === 'pvp-nearby') {
        this.pvpStatusText = msg.text ?? 'Challenge cancelled.';
        this.renderModal();
      } else if (msg.text) {
        this.callbacks.onToast(msg.text, 2600);
      }
      return;
    }

    if (msg.status === 'waiting_opponent') {
      if (this.pvpTeamSelect?.matchId === msg.matchId) {
        this.pvpTeamSelect.waiting = true;
        this.renderModal();
        return;
      }
      if (this.activeModal === 'pvp-nearby') {
        this.pvpStatusText = msg.text ?? 'Waiting for opponent...';
        this.renderModal();
        return;
      }
      if (msg.text) this.callbacks.onToast(msg.text, 2400);
      return;
    }

    const pb = this.pvpBattle;
    if (!pb || pb.matchId !== msg.matchId) return;

    if (msg.status === 'action_accepted') {
      pb.waiting = true;
      pb.confirmingForfeit = false;
      pb.statusBanner = msg.text ?? 'Waiting for opponent...';
      this.renderPvpBottomPanel();
    } else if (msg.status === 'paused') {
      pb.paused = true;
      pb.reconnectDeadlineAt = msg.reconnectDeadlineAt ?? null;
      pb.statusBanner = msg.text ?? 'Opponent disconnected. Waiting to reconnect...';
      this.renderPvpBottomPanel();
    } else if (msg.status === 'resumed') {
      pb.paused = false;
      pb.reconnectDeadlineAt = null;
      pb.deadlineAt = msg.deadlineAt ?? pb.deadlineAt;
      pb.statusBanner = pb.waiting ? 'Waiting for opponent...' : null;
      this.renderPvpBottomPanel();
    }
  }

  private renderPvpBottomPanel(): void {
    const pb = this.pvpBattle;
    if (!pb || pb.finished) return;
    const myActive = pb.myTeam[pb.activeIdx] ?? pb.myTeam[0];
    if (!myActive) return;
    const nowMs = this.getServerNow();
    const target = pb.paused ? pb.reconnectDeadlineAt : pb.deadlineAt;
    const countdownSec = target ? Math.max(0, Math.ceil((target - nowMs) / 1000)) : 0;
    const effectivenessHints = myActive.moves.map((mv) => {
      const mult = getAuthenticTypeEffectiveness(
        this.engine.db.typeChart,
        mv.type,
        pb.oppActive.types,
        pb.oppActive.ability
      );
      return pvpMoveEffectivenessLabel(mult, mv.power);
    });
    const disabled = pb.animating || pb.paused || pb.waiting;
    this.battleRenderer.updateBottomPanel('busy', pb.message, myActive.moves, myActive.name, 0, {
      turn: pb.turn,
      countdownSec,
      message: pb.message,
      moves: myActive.moves,
      effectivenessHints,
      team: pb.myTeam,
      activeIdx: pb.activeIdx,
      mode: pb.needSwitch ? 'switch' : pb.mode,
      forcedSwitch: pb.needSwitch,
      waiting: pb.waiting,
      disabled,
      confirmingForfeit: pb.confirmingForfeit,
      statusBanner: pb.statusBanner,
      weather: pb.weather,
    });
  }

  private showPvpResultScreen(
    winner: 'me' | 'peer' | 'draw',
    opponentName: string,
    events: string[],
    reason?: string
  ): void {
    this.battleOverlay.insertAdjacentHTML(
      'beforeend',
      pvpResultCardHtml({ winner, opponentName, events, reason })
    );
    this.battleOverlay.querySelector('#pg-pvp-result-close')?.addEventListener('click', () => {
      this.closePvpBattle();
    });
  }

  private closePvpBattle(): void {
    this.clearPvpCountdownTimer();
    this.pvpBattle = null;
    this.battleRenderer.cancelAnimations();
    this.battleOverlay.classList.remove('visible');
    this.battleOverlay.innerHTML = '';
    this.sound.wasmAudio.resumeAfterBattle();
    this.saveSync.setInBattle(false);
    this.callbacks.onBattleStateChanged(false);
  }

  private handlePvpSwitchClick(partyIdx: number): void {
    const pb = this.pvpBattle;
    if (!pb || pb.finished || pb.animating || pb.paused || pb.waiting) return;
    if (pb.needSwitch) {
      pb.waiting = true;
      pb.statusBanner = 'Waiting for opponent...';
      this.renderPvpBottomPanel();
      this.pvpSenders?.sendSwitch(pb.matchId, partyIdx);
      return;
    }
    pb.waiting = true;
    pb.statusBanner = 'Waiting for opponent...';
    this.renderPvpBottomPanel();
    this.pvpSenders?.sendAction(pb.matchId, pb.turn, { kind: 'switch', partyIdx });
  }

  private handlePvpModeChange(mode: 'moves' | 'switch'): void {
    const pb = this.pvpBattle;
    if (!pb || pb.finished || pb.animating || pb.paused || pb.waiting || pb.needSwitch) return;
    pb.mode = mode;
    this.renderPvpBottomPanel();
  }

  private handlePvpForfeitConfirm(): void {
    const pb = this.pvpBattle;
    if (!pb || pb.finished) return;
    pb.confirmingForfeit = false;
    pb.waiting = true;
    pb.statusBanner = 'Forfeiting...';
    this.renderPvpBottomPanel();
    this.pvpSenders?.sendAction(pb.matchId, pb.turn, { kind: 'forfeit' });
  }

  public setMapWorld(
    world: Pick<WorldData, 'width' | 'height' | 'grid' | 'buildings' | 'gps'>,
    getPose: () => { row: number; col: number; facing: Direction; cameraYawRad: number }
  ): void {
    this.mapWorld = world;
    this.playerPoseGetter = getPose;
  }

  public getServerNowMs(): number {
    return this.getServerNow();
  }

  public getEarnedBadgeCount(): number {
    return this.badges.filter((b) => b.earned).length;
  }

  public getNextStep(): NextStepResult {
    const pose = this.playerPoseGetter?.() ?? {
      row: this.lastPlayerRow,
      col: this.lastPlayerCol,
      facing: this.lastPlayerFacing,
      cameraYawRad: 0,
    };
    return computeNextStep({
      party: this.party,
      bag: this.bag,
      badges: this.badges,
      badgesRequired: this.eventConfig.badgesRequired ?? 4,
      gyms: this.eventConfig.gyms,
      buildings: this.mapWorld?.buildings ?? [],
      row: pose.row,
      col: pose.col,
      metersPerTile: this.mapWorld?.gps?.metersPerTile ?? 3,
      cameraYawRad: pose.cameraYawRad,
      cooldowns: this.gymCooldowns,
      nowMs: this.getServerNow(),
    });
  }

  public openMenuPanel(): void {
    if (this.isBattleActive) return;
    this.closeDialogue();
    this.activeModal = 'menu';
    this.modalOverlay.classList.add('visible');
    this.renderModal();
  }

  public openMapPanel(): void {
    if (this.isBattleActive) return;
    this.closeDialogue();
    this.activeModal = 'map';
    this.modalOverlay.classList.add('visible');
    this.renderModal();
  }

  public openHelpPanel(): void {
    if (this.isBattleActive) return;
    this.closeDialogue();
    this.activeModal = 'help';
    this.modalOverlay.classList.add('visible');
    this.renderModal();
  }

  public setDockVisible(visible: boolean): void {
    const dock = this.layer.querySelector('.fr-mobile-dock') as HTMLElement | null;
    if (dock) dock.style.display = visible ? 'flex' : 'none';
  }

  public updateZoneBanner(zoneName: string, row: number, col: number, facing: Direction): void {
    this.lastPlayerRow = row;
    this.lastPlayerCol = col;
    this.lastPlayerFacing = facing;
    this.zoneTitleEl.textContent = zoneName.toUpperCase();
    this.zoneSubEl.textContent = this.store.repelSteps > 0 ? `REPEL ${this.store.repelSteps}` : '';
    if (this.activeModal === 'map') {
      this.renderModal();
    }
  }

  /** Plays the canonical FireRed overworld track for the current surface. */
  public setOverworldMusic(sem: number): void {
    const song =
      sem === SEM_TALL_GRASS
        ? FireRedBgm.VIRIDIAN_FOREST
        : sem === SEM_ROAD_MAIN
          ? FireRedBgm.ROUTE_3
          : sem === SEM_ROAD_PATH
            ? FireRedBgm.ROUTE_24
            : sem === SEM_WATER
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
      this.commitSave();
    }
    return res;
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
            const targetPotions = this.eventConfig.startPotions;
            const targetPokeBalls = this.eventConfig.startBalls;
            const targetGreatBalls = this.eventConfig.greatBallRefill ?? 5;
            const greatBadgeReq = this.eventConfig.greatBallBadgeCount ?? 2;
            const hasGreat = this.store.badges.filter((b) => b.earned).length >= greatBadgeReq;
            this.store.healAtCentre(targetPotions, targetPokeBalls, targetGreatBalls, greatBadgeReq);
            this.commitSave();
            this.callbacks.onInventoryChanged?.();
            this.sound.playSfx('ui_heal');
            this.closeDialogue();
            this.callbacks.onToast(
              hasGreat
                ? `Party restored! Poké Balls (${targetPokeBalls}), Great Balls (${targetGreatBalls}) & Potions (${targetPotions}) refilled.`
                : `Party restored! Poké Balls (${targetPokeBalls}) & Potions (${targetPotions}) refilled.`
            );
          },
        },
        { label: 'No thanks', onClick: () => this.closeDialogue() },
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
            this.closeDialogue();
            this.startTrainerBattle(npc.trainerSlug!, 'grass', undefined, npc.id);
          },
        },
        { label: 'Later', onClick: () => this.closeDialogue() },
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
            const targetPotions = this.eventConfig.startPotions;
            const targetPokeBalls = this.eventConfig.startBalls;
            const targetGreatBalls = this.eventConfig.greatBallRefill ?? 5;
            const greatBadgeReq = this.eventConfig.greatBallBadgeCount ?? 2;
            const hasGreat = this.store.badges.filter((b) => b.earned).length >= greatBadgeReq;
            this.store.healAtCentre(targetPotions, targetPokeBalls, targetGreatBalls, greatBadgeReq);
            this.sound.playSfx('ui_heal');
            this.commitSave();
            this.callbacks.onInventoryChanged?.();
            this.closeDialogue();
            this.callbacks.onToast(
              hasGreat
                ? `Team restored! Poké Balls (${targetPokeBalls}), Great Balls (${targetGreatBalls}) & Potions (${targetPotions}) refilled.`
                : `Team restored! Poké Balls (${targetPokeBalls}) & Potions (${targetPotions}) refilled.`,
              2400
            );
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
      this.showDialogue(
        `${bldg.name} is closed for the event. Visit a PokéCenter for free healing and Potion refills!`,
        [this.dismissDialogueButton('CLOSE')]
      );
      return;
    }

    const gym = findGymForBuilding(bldg.id, this.eventConfig.gyms);
    if (gym) {
      this.closeDialogue();
      this.activeGymModalConfig = gym;
      this.activeModal = 'gym-entry';
      this.modalOverlay.classList.add('visible');
      this.renderModal();
      return;
    }

    if (bldg.kind.includes('gym')) {
      this.showDialogue(`${bldg.name} — No gym is assigned to this building.`, [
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
      this.bakedBackDataUrl = baked.backDataUrl;
    }
    if (updateStarter && this.party.length > 0) {
      this.store.syncStarter(profile.starterSpecies as StarterSlug);
    }
    this.commitSave();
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
    this.stopQrScan();
    const wasLeague = this.activeModal === 'league';
    this.activeModal = null;
    this.pendingItemSlug = null;
    this.partyReturnToBag = false;
    this.forcedBattleSwitch = false;
    if (wasLeague && !this.pvpBattle && !this.pvpTeamSelect) {
      this.clearPvpCountdownTimer();
    }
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
    return buildPocketEntries(this.engine.db, this.bag, pocket).filter((e) => e.slug !== 'master_ball');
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
            this.commitSave();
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
            this.commitSave();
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
          this.commitSave();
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
          this.commitSave();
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

    if (this.activeModal === 'move-learn') {
      const pending = this.pendingMoveLearns[0];
      const mon = pending ? this.party[pending.slot] : undefined;
      const mv = pending ? this.engine.db.moves[String(pending.moveId)] : undefined;
      if (!pending || !mon || !mv) {
        this.pendingMoveLearns.shift();
        this.advancePendingMoveLearn();
        return;
      }
      this.modalBody.innerHTML = moveLearnModalHtml({
        mon,
        newMove: {
          moveId: mv.id,
          name: mv.name,
          typeName: this.engine.getTypeName(mv.type),
          power: mv.power,
          accuracy: mv.accuracy,
          pp: mv.pp,
          description: mv.description ?? '',
        },
      });
      this.modalBody.querySelector('#fr-learn-add')?.addEventListener('click', () => {
        const res = applyLearnedMove(this.engine.db, mon, mv.id);
        this.sound.playSfx('level_up');
        if (res.learned) {
          this.callbacks.onToast(`${mon.name} learned ${mv.name}!`, 2200);
          this.commitSave();
        }
        this.pendingMoveLearns.shift();
        this.advancePendingMoveLearn();
      });
      this.modalBody.querySelectorAll<HTMLButtonElement>('[data-replace-move]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const replaceIdx = Number(btn.dataset.replaceMove);
          const res = applyLearnedMove(this.engine.db, mon, mv.id, replaceIdx);
          this.sound.playSfx('level_up');
          if (res.learned) {
            this.callbacks.onToast(`${mon.name} forgot ${res.replacedName} and learned ${mv.name}!`, 2400);
            this.commitSave();
          }
          this.pendingMoveLearns.shift();
          this.advancePendingMoveLearn();
        });
      });
      this.modalBody.querySelector('#fr-learn-skip')?.addEventListener('click', () => {
        this.sound.playSfx('ui_cancel');
        this.callbacks.onToast(`${mon.name} did not learn ${mv.name}.`, 1800);
        this.pendingMoveLearns.shift();
        this.advancePendingMoveLearn();
      });
      return;
    }

    if (this.activeModal === 'box-swap') {
      const boxIdx = this.pendingBoxSwapIdx ?? this.store.pcBox.length - 1;
      const newMon = this.store.pcBox[boxIdx];
      if (!newMon) {
        this.pendingBoxSwapIdx = null;
        this.closeModal();
        return;
      }
      this.modalBody.innerHTML = boxSwapModalHtml({
        party: this.party,
        newMon,
      });
      this.modalBody.querySelectorAll<HTMLButtonElement>('[data-swap-party]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const partyIdx = Number(btn.dataset.swapParty);
          if (this.store.swapPartyWithBox(partyIdx, boxIdx)) {
            this.sound.playSfx('ui_confirm');
            this.commitSave();
            this.callbacks.onToast(`Swapped ${newMon.name} into your party!`, 2400);
          }
          this.pendingBoxSwapIdx = null;
          this.closeModal();
        });
      });
      this.modalBody.querySelector('#fr-box-swap-keep')?.addEventListener('click', () => {
        this.sound.playSfx('ui_cancel');
        this.callbacks.onToast(`${newMon.name} stayed in Box 1.`, 1800);
        this.pendingBoxSwapIdx = null;
        this.closeModal();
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
            this.commitSave();
            this.renderModal();
          }
        });
      });
      this.modalBody.querySelectorAll<HTMLButtonElement>('[data-pc-withdraw]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const idx = Number(btn.dataset.pcWithdraw);
          if (this.store.withdrawFromBox(idx)) {
            this.sound.playSfx('ui_confirm');
            this.commitSave();
            this.renderModal();
          }
        });
      });
      return;
    }

    if (this.activeModal === 'gym-entry') {
      const gym = this.activeGymModalConfig;
      if (!gym) {
        this.closeModal();
        return;
      }
      const alreadyEarned = Boolean(this.badges.find((b) => b.id === gym.badgeId)?.earned);
      const cooldownUntil = this.gymCooldowns[gym.gymId] ?? 0;
      const cooldownSec = Math.max(0, Math.ceil((cooldownUntil - this.getServerNow()) / 1000));
      const isOnline = this.gymOnlineChecker ? this.gymOnlineChecker() : false;
      const status = alreadyEarned
        ? 'earned'
        : cooldownSec > 0
          ? 'cooldown'
          : !isOnline
            ? 'offline'
            : 'ready';
      const message = alreadyEarned
        ? `You already hold the badge from ${gym.name}.`
        : cooldownSec > 0
          ? `Take a breather and train before challenging ${gym.name} again.`
          : !isOnline
            ? `Connect to the game server to challenge ${gym.name}.`
            : `At ${gym.name}, scan the printed QR code or type the gym code to battle.`;
      this.modalBody.innerHTML = gymEntryModalHtml({
        gymName: gym.name,
        status,
        message,
        isOnline,
        cooldownSec,
      });
      this.modalBody.querySelector('#fr-modal-close')?.addEventListener('click', () => this.closeModal());
      this.modalBody.querySelector('#pg-gym-scan-qr')?.addEventListener('click', () => this.startQrScan());
      this.modalBody.querySelector('#pg-gym-qr-stop')?.addEventListener('click', () => {
        this.stopQrScan();
        const wrap = this.modalBody.querySelector<HTMLElement>('#pg-gym-qr-wrap');
        if (wrap) wrap.style.display = 'none';
      });
      const codeInput = this.modalBody.querySelector<HTMLInputElement>('#pg-gym-code-input');
      codeInput?.addEventListener('input', () => {
        codeInput.value = parseGymQrPayload(codeInput.value);
      });
      this.modalBody.querySelector('#pg-gym-code-form')?.addEventListener('submit', (ev) => {
        ev.preventDefault();
        this.submitGymCode(codeInput?.value ?? '');
      });
      return;
    }

    if (this.activeModal === 'gym-loss') {
      const loss = this.activeGymLossView;
      if (!loss) {
        this.closeModal();
        return;
      }
      const cooldownSec = Math.max(0, Math.ceil((loss.cooldownUntilMs - this.getServerNow()) / 1000));
      this.modalBody.innerHTML = gymLossModalHtml({ hint: loss.hint, cooldownSec });
      const dismiss = () => {
        this.activeGymLossView = null;
        this.closeModal();
      };
      this.modalBody.querySelector('#fr-modal-close')?.addEventListener('click', dismiss);
      this.modalBody.querySelector('#pg-gym-loss-ok')?.addEventListener('click', dismiss);
      return;
    }

    if (this.activeModal === 'pvp-nearby') {
      const isOnline = this.pvpSenders?.isOnline() ?? false;
      const radius = this.eventConfig.pvpChallengeRadiusTiles ?? 3;
      const pos = this.pvpSenders?.getPlayerPos() ?? { row: this.lastPlayerRow, col: this.lastPlayerCol };
      const nearby = (this.pvpSenders?.getRemotePlayers() ?? [])
        .map((rp) => {
          const distTiles = Math.max(Math.abs(rp.row - pos.row), Math.abs(rp.col - pos.col));
          return {
            playerId: rp.playerId,
            name: rp.name,
            distTiles,
            inRange: distTiles <= radius,
            busy: Boolean(rp.busy),
          };
        })
        .sort((a, b) => Number(b.inRange) - Number(a.inRange) || a.distTiles - b.distTiles);

      this.modalBody.innerHTML = pvpNearbyModalHtml({
        isOnline,
        party: this.party,
        nearby,
        challengeRadius: radius,
        statusText: this.pvpStatusText,
      });
      this.modalBody.querySelector('#pg-pvp-close')?.addEventListener('click', () => this.closeModal());
      this.modalBody.querySelectorAll<HTMLButtonElement>('[data-pvp-challenge]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const targetId = btn.dataset.pvpChallenge;
          if (!targetId) return;
          this.pvpSenders?.sendChallenge(targetId);
          this.pvpStatusText = 'Sending challenge...';
          this.renderModal();
        });
      });
      return;
    }

    if (this.activeModal === 'pvp-team') {
      const ts = this.pvpTeamSelect;
      if (!ts) {
        this.closeModal();
        return;
      }
      const countdownSec = Math.max(0, Math.ceil((ts.deadlineAt - this.getServerNow()) / 1000));
      this.modalBody.innerHTML = pvpTeamSelectModalHtml({
        opponentName: ts.opponentName,
        battleLevel: ts.battleLevel,
        requiredCount: ts.requiredCount,
        team: ts.team,
        selected: ts.selected,
        countdownSec,
        waiting: ts.waiting,
      });
      this.modalBody.querySelectorAll<HTMLButtonElement>('[data-pvp-pick]').forEach((btn) => {
        btn.addEventListener('click', () => {
          if (!this.pvpTeamSelect || this.pvpTeamSelect.waiting) return;
          const idx = Number(btn.dataset.pvpPick);
          const pos = this.pvpTeamSelect.selected.indexOf(idx);
          if (pos >= 0) {
            this.pvpTeamSelect.selected.splice(pos, 1);
          } else if (this.pvpTeamSelect.selected.length < this.pvpTeamSelect.requiredCount) {
            this.pvpTeamSelect.selected.push(idx);
          }
          this.renderModal();
        });
      });
      this.modalBody.querySelector('#pg-pvp-team-lock')?.addEventListener('click', () => {
        if (!this.pvpTeamSelect || this.pvpTeamSelect.waiting) return;
        if (this.pvpTeamSelect.selected.length !== this.pvpTeamSelect.requiredCount) return;
        this.pvpTeamSelect.waiting = true;
        this.renderModal();
        this.pvpSenders?.sendTeam(this.pvpTeamSelect.matchId, [...this.pvpTeamSelect.selected]);
      });
      return;
    }

    if (this.activeModal === 'league') {
      const isOnline = this.leagueSenders ? this.leagueSenders.isOnline() : false;
      this.modalBody.innerHTML = leagueModalHtml({
        snapshot: this.leagueSnapshot,
        myState: this.leagueMyState,
        selectedPicks: this.leagueSelectedPicks,
        isOnline,
        nowMs: this.getServerNow(),
        statusMessage: this.leagueStatusText,
      });
      this.modalBody.querySelector('#pg-league-close')?.addEventListener('click', () => this.closeModal());
      this.modalBody.querySelector('#pg-league-checkin-form')?.addEventListener('submit', (ev) => {
        ev.preventDefault();
        const input = this.modalBody.querySelector<HTMLInputElement>('#pg-league-venue-code');
        const code = input?.value.trim().toUpperCase() ?? '';
        if (!code) return;
        this.leagueStatusText = 'Checking in...';
        this.leagueSenders?.sendCheckin(code);
        this.renderModal();
      });
      this.modalBody.querySelectorAll<HTMLButtonElement>('[data-league-pick]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const raw = btn.dataset.leaguePick ?? '';
          const [source, idxStr] = raw.split(':');
          const idx = Number(idxStr);
          if ((source !== 'party' && source !== 'box') || !Number.isInteger(idx)) return;
          const pos = this.leagueSelectedPicks.findIndex((p) => p.source === source && p.idx === idx);
          if (pos >= 0) {
            this.leagueSelectedPicks.splice(pos, 1);
          } else {
            const req = this.leagueMyState?.requiredCount ?? 3;
            if (this.leagueSelectedPicks.length < req) {
              this.leagueSelectedPicks.push({ source, idx });
            }
          }
          this.renderModal();
        });
      });
      this.modalBody.querySelector('#pg-league-team-lock')?.addEventListener('click', () => {
        const req = this.leagueMyState?.requiredCount ?? 3;
        if (this.leagueSelectedPicks.length !== req) return;
        this.leagueStatusText = 'Locking Lv.30 team...';
        this.leagueSenders?.sendTeam([...this.leagueSelectedPicks]);
        this.renderModal();
      });
      return;
    }

    if (this.activeModal === 'menu') {
      const earned = this.getEarnedBadgeCount();
      const required = this.eventConfig.badgesRequired ?? 4;
      this.modalBody.innerHTML = menuModalHtml({
        badgesEarned: earned,
        badgesRequired: required,
        leagueQualified: earned >= required,
        pocketActive: Boolean(this.callbacks.isPocketModeActive?.()),
        gpsLabel: this.callbacks.getGpsLabel?.(),
      });
      this.modalBody.querySelector('#fr-modal-close')?.addEventListener('click', () => this.closeModal());
      this.modalBody.querySelectorAll<HTMLButtonElement>('[data-menu-action]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const action = btn.dataset.menuAction;
          this.sound.playSfx('ui_confirm');
          if (action === 'party') this.openModal('party');
          else if (action === 'bag') this.openBag(false);
          else if (action === 'map') this.openMapPanel();
          else if (action === 'pvp') this.openPvpPanel();
          else if (action === 'trainer') this.openModal('trainer');
          else if (action === 'league') this.openLeaguePanel();
          else if (action === 'help') this.openHelpPanel();
          else if (action === 'pocket') {
            this.closeModal();
            this.callbacks.onTogglePocketMode?.();
          }
        });
      });
      return;
    }

    if (this.activeModal === 'map') {
      if (!this.mapWorld) {
        this.callbacks.onToast('Map data is still loading, so wait a moment and try again.', 2400);
        this.closeModal();
        return;
      }
      const pose = this.playerPoseGetter?.() ?? {
        row: this.lastPlayerRow,
        col: this.lastPlayerCol,
        facing: this.lastPlayerFacing,
        cameraYawRad: 0,
      };
      const points = computeCampusMapPoints({
        world: this.mapWorld,
        gyms: this.eventConfig.gyms,
        badges: this.badges,
        cooldowns: this.gymCooldowns,
        playerRow: pose.row,
        playerCol: pose.col,
        playerFacing: pose.facing,
        nowMs: this.getServerNow(),
      });
      this.modalBody.innerHTML = mapModalHtml({ points });
      this.modalBody.querySelector('#fr-modal-close')?.addEventListener('click', () => this.closeModal());
      return;
    }

    if (this.activeModal === 'help') {
      const earned = this.getEarnedBadgeCount();
      const required = this.eventConfig.badgesRequired ?? 4;
      const online = this.gymOnlineChecker ? this.gymOnlineChecker() : false;
      this.modalBody.innerHTML = helpModalHtml({
        playerName: this.trainerProfile.name || 'Trainer',
        eventCode: this.callbacks.getEventCode?.() ?? null,
        helpdeskLocation: this.eventConfig.helpdeskLocation ?? 'Main Lobby Helpdesk',
        online,
        badgesEarned: earned,
        badgesRequired: required,
      });
      this.modalBody.querySelector('#fr-modal-close')?.addEventListener('click', () => this.closeModal());
      this.modalBody.querySelector('#pg-help-stuck-btn')?.addEventListener('click', () => {
        triggerGameStuckReset(
          localStorageAdapter,
          () => window.location.reload(),
          () => this.callbacks.onDisconnectForReset?.()
        );
      });
      return;
    }

    if (this.activeModal === 'trainer') {
      const earnedCount = this.badges.filter((b) => b.earned).length;
      const cardImgSrc = this.bakedCardDataUrl ?? '/assets/ui/v2/layers/walk_base_boy.png';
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
    if (capType === 'master_ball') {
      this.callbacks.onToast('Master Balls are disabled for this event, so pick another ball.');
      return;
    }
    if (!this.isBattleActive) {
      this.callbacks.onToast('Balls can only be thrown in wild battles, so keep walking near tall grass.');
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
      this.wasmEnginePromise = FireRedWasmEngine.loadFromUrl('/wasm/firered.wasm').catch((err) => {
        this.wasmEnginePromise = null;
        throw err;
      });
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
    this.saveSync.setInBattle(true);
    this.callbacks.onBattleStateChanged(true);
    this.wasmStage = new WasmBattleStage(this.battleOverlay, wasm, this.engine.db, this.sound, {
      onNeedBag: () => {
        wasm.syncWasmToState(this.store.state, this.engine.db, BattleOutcome.NONE, {
          levelCap: this.getCurrentLevelCap(),
        });
        this.openBag(true);
      },
      onNeedSwitch: () => {
        wasm.syncWasmToState(this.store.state, this.engine.db, BattleOutcome.NONE, {
          levelCap: this.getCurrentLevelCap(),
        });
        this.openPartyScreen('battle-switch', { forced: wasm.isForcedSwitch() });
      },
      onBattleFinished: (outcome) => this.finishWasmBattle(wasm, outcome),
    });
    this.wasmStage.mount();
  }

  private finishWasmBattle(wasm: FireRedWasmEngine, outcome: BattleOutcome): void {
    const levelCap = this.getCurrentLevelCap();
    const prevBoxLen = this.store.pcBox.length;
    wasm.syncWasmToState(this.store.state, this.engine.db, outcome, { levelCap });
    const caughtToBox = outcome === BattleOutcome.CAUGHT && this.store.pcBox.length > prevBoxLen;
    const prog = reconcilePostBattleProgression(
      this.engine.db,
      this.store.party,
      this.preBattleSnapshots,
      outcome,
      { levelCap, benchXpShare: this.eventConfig.benchXpShare }
    );
    const wasGymBattle = this.activeTrainerIsGym;
    const finishedGymTicket = this.activeGymTicket;
    const onFinishedCb = this.pendingBattleFinishedCb;
    this.pendingBattleFinishedCb = null;
    wasm.setCustomEnemy(false);
    wasm.setGuaranteedCatch(false);

    let msg = 'Battle finished!';
    let gymLossHint: GymLossHint | null = null;
    if (finishedGymTicket) {
      const won = outcome === BattleOutcome.WON;
      const minBattleMs = (this.eventConfig.gymMinBattleSec ?? 45) * 1000;
      const sendAfterMs = finishedGymTicket.issuedAt + minBattleMs;
      this.gymSync.recordResult(
        finishedGymTicket.ticketId,
        finishedGymTicket.gymId,
        finishedGymTicket.badgeId,
        won,
        this.getServerNow(),
        sendAfterMs
      );
      if (won) {
        const online = this.gymOnlineChecker ? this.gymOnlineChecker() : false;
        msg = online
          ? 'Victory! Confirming your badge with the server...'
          : 'Victory saved! Will submit when back online.';
      } else {
        this.store.healParty(true);
        gymLossHint = getGymLossHint(finishedGymTicket.gymId);
        msg = 'Defeat! Your team has been healed for free.';
      }
    } else if (outcome === BattleOutcome.WON) {
      let extraMsg = '';
      if (this.wasmIsTrainerBattle && this.activeTrainerId) {
        this.store.markTrainerDefeated(this.activeTrainerId);
      }
      if (this.wasmIsTrainerBattle && this.activeTrainerBadgeId && this.store.earnBadge(this.activeTrainerBadgeId)) {
        const b = this.badges.find((x) => x.id === this.activeTrainerBadgeId);
        if (b) extraMsg += ` Earned the ${b.name}!`;
      }
      if (prog.benchAwards.length > 0) {
        const benchText = prog.benchAwards.map((a) => `${a.name} +${a.expGain} EXP`).join(', ');
        extraMsg += ` Bench: ${benchText}.`;
      }
      for (const evo of prog.evolutions) {
        extraMsg += ` ${evo.from} evolved into ${evo.to}!`;
      }
      msg = `Victory!${extraMsg}`;
    } else if (outcome === BattleOutcome.CAUGHT) {
      msg = 'Gotcha! Caught a wild POKéMON!';
    } else if (outcome === BattleOutcome.RAN || outcome === BattleOutcome.PLAYER_TELEPORTED) {
      msg = 'Got away safely!';
    } else if (outcome === BattleOutcome.LOST) {
      this.store.healParty(true);
      msg = 'You scurried back to heal your team...';
    }

    if (wasGymBattle) {
      this.store.healParty(true);
    }

    this.wasmStage?.unmount();
    this.wasmStage = null;
    this.sound.wasmAudio.resumeAfterBattle();
    this.wasmLoading = false;
    this.wasmIsTrainerBattle = false;
    this.activeTrainerBadgeId = null;
    this.activeTrainerId = null;
    this.activeTrainerIsGym = false;
    this.activeGymTicket = null;
    this.preBattleSnapshots = [];
    this.closeModal();
    this.battleOverlay.classList.remove('visible');
    this.callbacks.onBattleStateChanged(false);
    this.commitSave();
    this.saveSync.setInBattle(false);
    this.callbacks.onInventoryChanged?.();
    this.callbacks.onToast(msg, 2800);

    if (finishedGymTicket) {
      this.flushPendingGymResults();
      if (gymLossHint) {
        this.activeGymLossView = {
          hint: gymLossHint,
          cooldownUntilMs: this.getServerNow() + (this.eventConfig.gymLossCooldownSec ?? 300) * 1000,
        };
        this.activeModal = 'gym-loss';
        this.modalOverlay.classList.add('visible');
        this.renderModal();
        return;
      }
    }

    if (caughtToBox) {
      this.openBoxSwap(this.store.pcBox.length - 1);
      return;
    }

    if (prog.pendingMoves.length > 0) {
      this.pendingMoveLearns = [...this.pendingMoveLearns, ...prog.pendingMoves];
      this.advancePendingMoveLearn();
    }
    if (onFinishedCb) {
      onFinishedCb(outcome);
    }
  }

  public startWildEncounter(
    forcedSpecies?: string,
    forcedLevel?: number,
    terrain = 'grass',
    forcedMoves?: number[],
    opts?: { guaranteedCatch?: boolean; onFinished?: (outcome: BattleOutcome) => void }
  ): void {
    if (this.isBattleActive) return;
    if (this.eventPaused && !opts?.guaranteedCatch) {
      this.callbacks.onToast(`Event is paused: ${this.eventPauseReason ?? 'New battles are blocked.'}`, 2800);
      return;
    }
    const zone = findZoneForTile(this.lastPlayerRow, this.lastPlayerCol);
    const rolled = forcedSpecies
      ? null
      : rollZoneEncounter(
          this.engine.db,
          zone,
          this.getHighestPartyLevel(),
          this.getCurrentLevelCap(),
          this.engine.rng,
          this.eventConfig.wildLevelMin ?? 3
        );
    const targetSpecies = forcedSpecies ?? rolled?.species ?? 'pidgey';
    const targetLevel = forcedLevel ?? rolled?.level ?? 5;
    const targetMoves = forcedMoves ?? rolled?.moves ?? [];
    const enemySpeciesId = resolveSpeciesId(this.engine.db, targetSpecies);
    this.activeTrainerBadgeId = null;
    this.activeTrainerIsGym = false;
    this.pendingBattleFinishedCb = opts?.onFinished ?? null;
    this.callbacks.onEncounterOfferChanged?.(null);
    this.snapshotPreBattleMons();
    this.wasmLoading = true;
    this.saveSync.setInBattle(true);
    this.sound.unlock();
    this.sound.playEncounterStart();
    this.callbacks.onBattleStateChanged(true);
    const transitionDone = this.playEncounterTransition();

    void Promise.all([this.getWasmEngine(), transitionDone])
      .then(([wasm]) => {
        this.battleOverlay.classList.add('visible');
        this.battleOverlay.innerHTML = '';
        this.wasmLoading = false;
        wasm.setXpMultiplier(this.eventConfig.xpMultiplier);
        wasm.setLevelCap(this.getCurrentLevelCap());
        wasm.setCustomEnemy(false);
        wasm.setGuaranteedCatch(Boolean(opts?.guaranteedCatch));
        wasm.syncStateToWasm(this.store.state, this.engine.db);
        wasm.setEnemyMon(0, enemySpeciesId, targetLevel, targetMoves);
        wasm.startWildBattle(terrain);
        this.launchWasmStage(wasm, false);
      })
      .catch((err) => {
        console.error('[PokeGrid] FireRed WASM battle failed to load/start', err);
        this.showBattleLaunchError(
          'Battle failed to start.',
          'Check your connection and tap Reload or try again in a moment.'
        );
      });
  }

  private showBattleLaunchError(title: string, detail: string): void {
    this.battleOverlay.classList.add('visible');
    this.wasmLoading = false;
    this.activeTrainerBadgeId = null;
    this.activeTrainerId = null;
    this.activeTrainerIsGym = false;
    this.activeGymTicket = null;
    this.preBattleSnapshots = [];
    const message = formatActionableError(`${title} ${detail}`, 'Close this screen and try again.');
    this.battleOverlay.innerHTML = `<div class="pg-error-screen" role="alert"><div class="pg-error-card"><h2>${title}</h2><p>${message}</p><div class="pg-error-actions"><button type="button" class="fr-cmd-btn primary pg-tap-target" id="fr-wasm-fail-reload">Reload</button><button type="button" class="fr-cmd-btn pg-tap-target" id="fr-wasm-fail-close">Close</button></div></div></div>`;
    this.battleOverlay.querySelector('#fr-wasm-fail-reload')?.addEventListener('click', () => {
      triggerGameStuckReset(
        localStorageAdapter,
        () => window.location.reload(),
        () => this.callbacks.onDisconnectForReset?.()
      );
    });
    this.battleOverlay.querySelector('#fr-wasm-fail-close')?.addEventListener('click', () => {
      this.battleOverlay.classList.remove('visible');
      this.battleOverlay.innerHTML = '';
      this.saveSync.setInBattle(false);
      this.callbacks.onBattleStateChanged(false);
    });
  }

  public startGymBattle(ticket: ActiveGymTicket): void {
    if (this.isBattleActive) return;
    const trainerId = resolveTrainerId(ticket.trainerSlug, this.engine.db);
    if (trainerId === null) {
      this.gymSync.clearActiveTicketWithoutResult();
      this.showBattleLaunchError(
        'Gym battle failed to start.',
        'No cooldown was applied, so ask the gym volunteer to check this gym setup.'
      );
      return;
    }
    this.activeGymTicket = ticket;
    this.gymSync.setActiveTicket(ticket);
    this.activeTrainerBadgeId = ticket.badgeId;
    this.activeTrainerId = null;
    this.activeTrainerIsGym = true;
    // Spec 06: free full heal before every gym battle.
    this.store.healParty(true);
    this.snapshotPreBattleMons();
    this.wasmLoading = true;
    this.saveSync.setInBattle(true);
    this.sound.unlock();
    this.sound.playEncounterStart();
    this.callbacks.onBattleStateChanged(true);
    const transitionDone = this.playEncounterTransition();

    void Promise.all([this.getWasmEngine(), transitionDone])
      .then(([wasm]) => {
        this.battleOverlay.classList.add('visible');
        this.battleOverlay.innerHTML = '';
        this.wasmLoading = false;
        wasm.reset();
        wasm.setXpMultiplier(this.eventConfig.xpMultiplier);
        wasm.setLevelCap(this.getCurrentLevelCap());
        wasm.syncStateToWasm(this.store.state, this.engine.db);
        wasm.setCustomEnemy(true);
        ticket.team.forEach((m, slot) => {
          wasm.setEnemyMon(slot, m.speciesId, m.level, m.moves);
        });
        wasm.startTrainerBattle(trainerId, 'building');
        this.launchWasmStage(wasm, true);
      })
      .catch((err) => {
        console.error('[PokeGrid] FireRed WASM gym battle failed to load/start', err);
        this.gymSync.clearActiveTicketWithoutResult();
        this.showBattleLaunchError(
          'Gym battle failed to start.',
          'No cooldown was applied, so check your connection and try entering again.'
        );
      });
  }

  public startTrainerBattle(
    trainerSlug: string,
    terrain = 'building',
    badgeId?: string,
    npcId?: string,
    opts?: {
      customEnemy?: Array<{ speciesId: number; level: number; moves: number[] }>;
      onFinished?: (outcome: BattleOutcome) => void;
    }
  ): void {
    if (this.isBattleActive) return;
    if (this.eventPaused && !opts?.customEnemy) {
      this.callbacks.onToast(`Event is paused: ${this.eventPauseReason ?? 'New battles are blocked.'}`, 2800);
      return;
    }
    const trainerId = resolveTrainerId(trainerSlug, this.engine.db);
    if (trainerId === null) {
      this.showBattleLaunchError(
        'Trainer battle failed to start.',
        'Ask an organiser to check this trainer setup before retrying.'
      );
      return;
    }
    this.activeTrainerBadgeId = badgeId ?? null;
    this.activeTrainerId = npcId ?? null;
    this.activeTrainerIsGym = Boolean(badgeId);
    this.pendingBattleFinishedCb = opts?.onFinished ?? null;
    if (this.activeTrainerIsGym) {
      // Spec 06: free full heal before every gym battle.
      this.store.healParty(true);
    }
    this.snapshotPreBattleMons();
    this.wasmLoading = true;
    this.saveSync.setInBattle(true);
    this.sound.unlock();
    this.sound.playEncounterStart();
    this.callbacks.onBattleStateChanged(true);
    const transitionDone = this.playEncounterTransition();

    void Promise.all([this.getWasmEngine(), transitionDone])
      .then(([wasm]) => {
        this.battleOverlay.classList.add('visible');
        this.battleOverlay.innerHTML = '';
        this.wasmLoading = false;
        wasm.setXpMultiplier(this.eventConfig.xpMultiplier);
        wasm.setLevelCap(this.getCurrentLevelCap());
        wasm.setGuaranteedCatch(false);
        wasm.syncStateToWasm(this.store.state, this.engine.db);
        if (opts?.customEnemy && opts.customEnemy.length > 0) {
          wasm.setCustomEnemy(true);
          opts.customEnemy.forEach((m, slot) => {
            wasm.setEnemyMon(slot, m.speciesId, m.level, m.moves);
          });
        } else {
          wasm.setCustomEnemy(false);
        }
        wasm.startTrainerBattle(trainerId, terrain);
        this.launchWasmStage(wasm, true);
      })
      .catch((err) => {
        console.error('[PokeGrid] FireRed WASM trainer battle failed to load/start', err);
        this.showBattleLaunchError(
          'Trainer battle failed to start.',
          'Check your connection and try again.'
        );
      });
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
    if (this.pvpBattle) {
      const pb = this.pvpBattle;
      if (pb.finished || pb.animating || pb.paused || pb.waiting || pb.needSwitch) return;
      pb.waiting = true;
      pb.confirmingForfeit = false;
      pb.statusBanner = 'Waiting for opponent...';
      this.renderPvpBottomPanel();
      this.pvpSenders?.sendAction(pb.matchId, pb.turn, { kind: 'move', moveIdx: idx });
      return;
    }
    if (this.isAnimatingBattle || !this.store.battle) return;
    this.selectedMoveIdx = idx;
    await this.runBattleTurn({ kind: 'move', moveIdx: idx });
  }

  private async runBattleTurn(action: Parameters<GameStore['executeBattleTurn']>[0]): Promise<void> {
    if (this.isAnimatingBattle || !this.store.battle) return;
    const prevBoxLen = this.store.pcBox.length;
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
      if (this.activeTrainerIsGym) {
        this.store.healParty(true);
      }
      const unlearned = this.preBattleSnapshots.flatMap((snap, slot) => {
        const mon = this.store.party[slot];
        return mon ? collectUnlearnedLevelMoves(this.engine.db, mon, snap.level, mon.level, slot) : [];
      });
      this.activeTrainerBadgeId = null;
      this.activeTrainerIsGym = false;
      this.preBattleSnapshots = [];
      this.commitSave();
      this.endBattle(`${res.message}${badgeMsg}`);
      if (unlearned.length > 0) {
        this.pendingMoveLearns = [...this.pendingMoveLearns, ...unlearned];
        this.advancePendingMoveLearn();
      }
      return;
    }

    if (res.status === 'caught' || res.status === 'escaped') {
      const caughtToBox = res.status === 'caught' && this.store.pcBox.length > prevBoxLen;
      this.commitSave();
      this.callbacks.onInventoryChanged?.();
      this.endBattle(res.message);
      if (caughtToBox) {
        this.openBoxSwap(this.store.pcBox.length - 1);
      }
      return;
    }

    if (res.status === 'whiteout') {
      this.store.healParty(true);
      this.activeTrainerBadgeId = null;
      this.activeTrainerIsGym = false;
      this.preBattleSnapshots = [];
      this.commitSave();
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
    this.saveSync.setInBattle(false);
    this.callbacks.onBattleStateChanged(false);
    if (msg) this.callbacks.onToast(msg, 2800);
  }
}
