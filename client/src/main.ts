import './style.css';
import * as THREE from 'three';
import { preloadEventAssets, registerServiceWorker, type PreloadProgress } from './assetPreloader';
import { FireRedEngine, type FireRedDatabase } from './engine/fireredEngine';
import { GameHud } from './gameHud';
import {
  GpsFilterPipeline,
  SpeedLockTracker,
  WakeLockController,
  movementDeltaToDirection,
} from './gps';
import { IntroScreen } from './introScreen';
import { mountLeagueAdmin, mountLeagueProjector } from './leagueProjector';
import {
  INTRO_SEEN_KEY,
  SAFETY_RULES,
  TUTORIAL_STEP,
  formatRuleCardText,
  getInitialOnboardingParams,
  isInsideTutorialArea,
} from './core/onboarding';
import { OnboardingScreen, type OnboardingMode } from './onboardingScreen';
import { mountOrganiserDashboard, mountOrganiserPrint, mountOrganiserWorldEditor } from './organiserPage';
import { PlayerController } from './player';
import { SpriteBaker } from './spriteBaker';
import { MultiplayerClient, detectInAppBrowser, joinWithCode, loadAuth, type RemotePlayerState } from './net/mpClient';
import { loadAllAssetTextures } from './textures';
import { loadTrainerProfile, saveTrainerProfile, type TrainerProfile } from './trainerProfile';
import { BattleOutcome, resolveSpeciesId } from './wasm/fireredWasmClient';
import {
  type BuildingSpec,
  type Direction,
  type NpcSpec,
  type SignSpec,
  type WorldData,
} from './types';
import {
  doorKey,
  findAdjacentNpc,
  findAdjacentSign,
  findWalkablePath,
  getGpsArrivalAction,
  screenDirToGridDir,
  SEM_LABELS,
  spawnCampusNpcs,
  tileKey,
} from './core/overworld';
import {
  computeBearingToNearestCentre,
  getTotalCatchBalls,
  isOnOrAdjacentToGrass,
} from './core/encounters';
import {
  RESYNC_FLAG_KEY,
  formatActionableError,
  formatCutoffCountdown,
  formatGpsQuality,
} from './core/playerHud';
import { localStorageAdapter } from './storage/browserStorage';
import { buildWorldScene } from './worldBuilder';

async function bootstrap(): Promise<void> {
  const app = document.getElementById('app');
  if (!app) throw new Error('Missing #app root');

  const pathName = window.location.pathname;
  if (/^\/league\/?$/.test(pathName)) {
    mountLeagueProjector(app);
    return;
  }
  if (/^\/league\/admin\/?$/.test(pathName)) {
    mountLeagueAdmin(app);
    return;
  }
  if (/^\/organiser\/print\/?$/.test(pathName)) {
    mountOrganiserPrint(app);
    return;
  }
  if (/^\/organiser\/world\/?$/.test(pathName)) {
    mountOrganiserWorldEditor(app);
    return;
  }
  if (/^\/organiser\/?$/.test(pathName)) {
    mountOrganiserDashboard(app);
    return;
  }
  void registerServiceWorker();

  const [res, dbRes, { textures, rawImages }] = await Promise.all([
    fetch('/world.json'),
    fetch('/data/firered_db.json'),
    loadAllAssetTextures(),
  ]);
  if (!res.ok) throw new Error(`Failed to fetch /world.json (${res.status})`);
  if (!dbRes.ok) throw new Error(`Failed to fetch /data/firered_db.json (${dbRes.status})`);
  const world: WorldData = await res.json();
  const fireRedDb: FireRedDatabase = await dbRes.json();
  const engine = new FireRedEngine(fireRedDb);

  // Renderer
  const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  app.appendChild(renderer.domElement);

  // Scene & Crisp Vibrant FireRed Daylight Lighting
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x7cc8ff);
  scene.fog = new THREE.Fog(0x8cd2ff, 62, 145);

  const hemi = new THREE.HemisphereLight(0xffffff, 0x5ec978, 1.45);
  scene.add(hemi);

  const sun = new THREE.DirectionalLight(0xfffbe8, 1.35);
  sun.position.set(45, 80, 60);
  scene.add(sun);

  const camera = new THREE.PerspectiveCamera(34, window.innerWidth / window.innerHeight, 0.5, 220);

  // Build World + Player
  const built = buildWorldScene(world, textures, rawImages);
  const { root, doorHighlightMesh } = built;
  scene.add(root);

  const player = new PlayerController(world, textures.playerSheet);
  scene.add(player.group);

  // Quick lookup maps for interactive doors, signs & NPCs (rebuilt after admin edits)
  if (!world.npcs || world.npcs.length === 0) {
    world.npcs = spawnCampusNpcs(world);
  }
  const doorAt = new Map<string, BuildingSpec>();
  const signAt = new Map<string, SignSpec>();
  const npcAt = new Map<string, NpcSpec>();
  const rebuildInteractiveIndexes = () => {
    doorAt.clear();
    for (const b of world.buildings) {
      doorAt.set(doorKey(b.doorRow, b.doorCol), b);
    }
    signAt.clear();
    for (const s of world.signs) {
      signAt.set(tileKey(s.row, s.col), s);
    }
    npcAt.clear();
    for (const npc of world.npcs ?? []) {
      npcAt.set(tileKey(npc.row, npc.col), npc);
      if (npc.row >= 0 && npc.row < world.height && npc.col >= 0 && npc.col < world.width) {
        world.collision[npc.row * world.width + npc.col] = 1;
      }
    }
  };
  rebuildInteractiveIndexes();

  // Always-visible, sunlight-readable outdoor status HUD (Spec 11)
  const hud = document.createElement('header');
  hud.id = 'pg-outdoor-hud';
  hud.className = 'pg-outdoor-hud';
  hud.setAttribute('aria-label', 'Event status');
  hud.innerHTML = `
    <div class="pg-status-strip">
      <div class="pg-status-pills">
        <span id="pg-badges-badge" class="pg-hud-pill badges">0/4 Badges</span>
        <span id="pg-cutoff-badge" class="pg-hud-pill cutoff">--:--</span>
        <span id="mp-status-badge" class="mp-status-badge offline" aria-live="polite">Offline</span>
        <span id="pg-gps-badge" class="pg-hud-pill gps manual">Manual</span>
      </div>
      <button type="button" id="fr-btn-help" class="pg-help-chip" aria-label="Help">? Help</button>
    </div>
    <button type="button" id="pg-next-step" class="pg-next-step" aria-live="polite">
      <span id="pg-next-step-tag" class="pg-next-step-tag">NEXT</span>
      <span id="pg-next-step-arrow" class="pg-next-step-arrow" aria-hidden="true">↑</span>
      <span id="pg-next-step-text" class="pg-next-step-text">Loading next step...</span>
    </button>
  `;
  app.appendChild(hud);

  const encounterBanner = document.createElement('button');
  encounterBanner.type = 'button';
  encounterBanner.className = 'encounter-banner';
  encounterBanner.textContent = 'Something is here! Tap to battle';
  app.appendChild(encounterBanner);

  const zeroBallsBanner = document.createElement('div');
  zeroBallsBanner.id = 'pg-zero-balls-banner';
  zeroBallsBanner.className = 'pg-zero-balls-banner';
  zeroBallsBanner.setAttribute('role', 'status');
  zeroBallsBanner.innerHTML = `<span class="pg-centre-arrow" aria-hidden="true">↑</span><span id="pg-zero-balls-text">Refill at a centre</span>`;
  app.appendChild(zeroBallsBanner);
  const zeroBallsArrowEl = zeroBallsBanner.querySelector<HTMLElement>('.pg-centre-arrow')!;
  const zeroBallsTextEl = zeroBallsBanner.querySelector<HTMLElement>('#pg-zero-balls-text')!;

  const toast = document.createElement('div');
  toast.className = 'toast';
  toast.setAttribute('role', 'status');
  toast.setAttribute('aria-live', 'polite');
  app.appendChild(toast);

  const speedLockBanner = document.createElement('div');
  speedLockBanner.className = 'pg-speed-banner';
  speedLockBanner.textContent = 'Slow down! Encounters and gym entry are paused until you walk.';
  app.appendChild(speedLockBanner);

  const oobBanner = document.createElement('div');
  oobBanner.id = 'pg-oob-banner';
  oobBanner.className = 'pg-oob-banner';
  oobBanner.setAttribute('role', 'alert');
  app.appendChild(oobBanner);

  const tutorialBanner = document.createElement('div');
  tutorialBanner.id = 'pg-tutorial-panel';
  tutorialBanner.className = 'pg-tutorial-panel';
  app.appendChild(tutorialBanner);

  const pocketOverlay = document.createElement('div');
  pocketOverlay.className = 'pg-pocket-overlay';
  pocketOverlay.innerHTML =
    '<div class="pg-pocket-card"><strong>Pocket mode</strong><span>Screen dimmed to save power. Tap to wake.</span></div>';
  app.appendChild(pocketOverlay);

  const actionBtn = document.createElement('button');
  actionBtn.type = 'button';
  actionBtn.className = 'action-btn';
  app.appendChild(actionBtn);

  const isDebugMode = new URLSearchParams(window.location.search).get('debug') === '1';

  const dpad = document.createElement('div');
  dpad.className = 'dpad';
  dpad.innerHTML = `
    <div class="empty"></div>
    <button type="button" data-dir="up" aria-label="Walk North">▲</button>
    <div class="empty"></div>
    <button type="button" data-dir="left" aria-label="Walk West">◀</button>
    <div class="empty"></div>
    <button type="button" data-dir="right" aria-label="Walk East">▶</button>
    <div class="empty"></div>
    <button type="button" data-dir="down" aria-label="Walk South">▼</button>
    <div class="empty"></div>
  `;
  if (isDebugMode) {
    app.appendChild(dpad);
  } else {
    dpad.style.display = 'none';
  }

  const badgesBadge = document.getElementById('pg-badges-badge')!;
  const cutoffBadge = document.getElementById('pg-cutoff-badge')!;
  const mpStatusBadge = document.getElementById('mp-status-badge')!;
  const gpsBadge = document.getElementById('pg-gps-badge')!;
  const btnHelp = document.getElementById('fr-btn-help')!;
  const nextStepBtn = document.getElementById('pg-next-step')!;
  const nextStepTagEl = document.getElementById('pg-next-step-tag')!;
  const nextStepArrowEl = document.getElementById('pg-next-step-arrow')!;
  const nextStepTextEl = document.getElementById('pg-next-step-text')!;

  let toastTimer: number | undefined;
  const showToast = (msg: string, durationMs = 2800) => {
    toast.textContent = msg;
    toast.classList.add('visible');
    if (toastTimer !== undefined) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toast.classList.remove('visible'), durationMs);
  };

  // Movement / GPS mode state (server controlled: manual or gps)
  let movementMode: 'manual' | 'gps' = 'manual';
  let speedLocked = false;
  let gpsStatus: 'manual' | 'waiting' | 'ok' | 'blocked' = 'manual';
  let gpsLastAccuracyM: number | null = null;
  let latestNextStepKind = 'catch';
  const gpsFilter = new GpsFilterPipeline();
  const clientSpeedTracker = new SpeedLockTracker();
  const wakeLock = new WakeLockController(
    async () => {
      const nav = navigator as Navigator & {
        wakeLock?: { request(type: 'screen'): Promise<{ release(): Promise<void> }> };
      };
      if (!nav.wakeLock) return null;
      return nav.wakeLock.request('screen');
    },
    () => document.visibilityState === 'visible'
  );
  document.addEventListener('visibilitychange', () => {
    void wakeLock.handleVisibilityChange(document.visibilityState === 'visible');
  });

  let startGpsWatch: () => void = () => {};
  let stopGpsWatch: () => void = () => {};
  let gpsActive = false;

  let updateOutdoorHud: () => void = () => {};

  const setPocketMode = (active: boolean) => {
    pocketOverlay.classList.toggle('visible', active);
    void wakeLock.setNeeded(active || gpsActive);
  };

  pocketOverlay.addEventListener('click', () => setPocketMode(false));

  const applySpeedLocked = (locked: boolean, warning?: string) => {
    if (locked && !speedLocked) {
      showToast(warning ?? 'Slow down! Encounters and gym entry are paused until you walk.', 3200);
    }
    speedLocked = locked;
    speedLockBanner.classList.toggle('visible', locked);
  };

  const applyMovementMode = (mode: 'manual' | 'gps', _expiresAt?: number | null) => {
    const changed = movementMode !== mode;
    movementMode = mode;
    if (mode === 'gps') {
      heldDirs.length = 0;
      queuedDir = null;
      autoPath = [];
      gpsStatus = 'waiting';
      startGpsWatch();
    } else {
      gpsStatus = 'manual';
      gpsLastAccuracyM = null;
      stopGpsWatch();
    }
    updateOutdoorHud();
    if (changed) {
      showToast(
        mode === 'gps' ? 'GPS mode is active, so walk outdoors to move.' : 'Manual walking is active for now.',
        2200
      );
    }
  };

  let handleServerPositionUpdate: (msg: {
    row: number;
    col: number;
    facing?: Direction;
    speedLocked: boolean;
    outOfBounds: boolean;
    outOfBoundsDirection?: string | null;
    returnDirection?: string | null;
    warning?: string;
  }) => void = () => {};

  const inAppLabel = detectInAppBrowser(navigator.userAgent);
  const renderInAppWarning = (container: HTMLElement, dismissible: boolean) => {
    const banner = document.createElement('div');
    banner.id = dismissible ? 'inapp-browser-warning' : 'inapp-browser-warning-join';
    banner.className = 'pg-inapp-warning';
    banner.setAttribute('role', 'alert');
    const text = document.createElement('span');
    text.textContent = `Opened inside ${inAppLabel}: your saved progress may vanish. Open this link in Chrome or Safari.`;
    banner.appendChild(text);
    if (dismissible) {
      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'pg-inapp-close';
      closeBtn.textContent = '×';
      closeBtn.setAttribute('aria-label', 'Dismiss warning');
      closeBtn.addEventListener('click', () => banner.remove());
      banner.appendChild(closeBtn);
    }
    container.appendChild(banner);
  };
  if (inAppLabel) {
    renderInAppWarning(app, true);
  }

  let activeProfile: TrainerProfile = loadTrainerProfile();
  const baker = new SpriteBaker(rawImages.playerSheet);
  let bakedAssets = baker.bakeCharacterAssets(activeProfile);
  player.setCustomSheetCanvas(bakedAssets.bakedWalkCanvas);

  let activeIntro: IntroScreen | null = null;
  let activeOnboarding: OnboardingScreen | null = null;
  let joinOverlayEl: HTMLElement | null = null;
  let tutorialOverlayEl: HTMLElement | null = null;
  let tutorialStep: number = TUTORIAL_STEP.LEGACY_DONE;
  let tutorialWalkCount = 0;
  let isLateJoiner = false;
  let eventReleased = false;
  let latestPreload: PreloadProgress = { loaded: 0, total: 1, pct: 0, done: false, swReady: false };
  let preloadStarted = false;

  const isBlockingOverlayOpen = () =>
    gameHud.isOverlayOpen() || Boolean(joinOverlayEl || activeIntro || activeOnboarding || tutorialOverlayEl);

  const clearQueuedMovement = () => {
    heldDirs.length = 0;
    queuedDir = null;
    autoPath = [];
  };

  const startAssetPreload = () => {
    if (preloadStarted) return;
    preloadStarted = true;
    void preloadEventAssets((p) => {
      latestPreload = p;
      const bar = document.getElementById('pg-preload-bar-fill');
      const txt = document.getElementById('pg-preload-text');
      if (bar) bar.style.width = `${p.pct}%`;
      if (txt) {
        txt.textContent = p.done
          ? `All ${p.total} assets ready${p.swReady ? ' (cached for outdoors)' : ''}`
          : `Loading game assets: ${p.loaded}/${p.total} (${p.pct}%)`;
      }
    });
  };

  const closeTutorialOverlay = () => {
    if (tutorialOverlayEl) {
      tutorialOverlayEl.remove();
      tutorialOverlayEl = null;
    }
  };

  const showLocationReleasePrompt = () => {
    closeTutorialOverlay();
    tutorialBanner.classList.remove('visible');
    const el = document.createElement('div');
    el.className = 'pg-onb-wait-overlay';
    el.innerHTML = `
      <div class="pg-onb-card">
        <h2>Event Started!</h2>
        <p>PokeGrid uses your phone's GPS location so walking across campus moves your trainer. Your location is only used during the event.</p>
        <button type="button" class="pg-game-btn primary" id="pg-enable-gps-play">Enable Location &amp; Play</button>
      </div>
    `;
    app.appendChild(el);
    tutorialOverlayEl = el;
    el.querySelector('#pg-enable-gps-play')?.addEventListener('click', () => {
      closeTutorialOverlay();
      mpClient.sendTutorialAction('ack_release');
      applyMovementMode('gps', null);
      startGpsWatch();
    });
  };

  const renderTutorialStepUI = () => {
    if (tutorialStep === TUTORIAL_STEP.LEGACY_DONE || tutorialStep === TUTORIAL_STEP.DONE) {
      closeTutorialOverlay();
      tutorialBanner.classList.remove('visible');
      return;
    }
    startAssetPreload();

    if (tutorialStep === TUTORIAL_STEP.LOOK_AND_STARTER) {
      closeTutorialOverlay();
      tutorialBanner.classList.remove('visible');
      const hasSeenIntro = (() => {
        try {
          return window.localStorage.getItem(INTRO_SEEN_KEY) === '1';
        } catch {
          return false;
        }
      })();
      const launchOnboard = () => openOnboarding('onboarding');
      if (!hasSeenIntro && !window.location.search.includes('nointro')) {
        try {
          window.localStorage.setItem(INTRO_SEEN_KEY, '1');
        } catch {
          // ignore storage errors
        }
        clearQueuedMovement();
        activeIntro = new IntroScreen(app, engine, () => {
          activeIntro = null;
          launchOnboard();
        });
      } else {
        launchOnboard();
      }
      return;
    }

    if (tutorialStep === TUTORIAL_STEP.INDOOR_WALK) {
      closeTutorialOverlay();
      const target = gameHud.getEventConfig().tutorialWalkSteps ?? 3;
      const rem = Math.max(0, target - tutorialWalkCount);
      tutorialBanner.innerHTML = `<strong>Indoor Tutorial</strong><span>Walk ${target} steps inside the starting area (${rem} left)</span>`;
      tutorialBanner.classList.add('visible');
      return;
    }

    if (tutorialStep === TUTORIAL_STEP.GUARANTEED_CATCH) {
      closeTutorialOverlay();
      tutorialBanner.innerHTML = `<strong>Practice Catch</strong><span>First wild creature cannot flee and always catches!</span><button type="button" class="pg-game-btn primary" id="pg-tut-catch-btn">Catch Now</button>`;
      tutorialBanner.classList.add('visible');
      tutorialBanner.querySelector('#pg-tut-catch-btn')?.addEventListener('click', () => {
        if (gameHud.isOverlayOpen()) return;
        gameHud.startWildEncounter('pidgey', 3, 'grass', [33], {
          guaranteedCatch: true,
          onFinished: (outcome) => {
            if (outcome === BattleOutcome.CAUGHT) {
              mpClient.sendTutorialAction('complete_catch');
            } else {
              showToast('Try again — throw a Poké Ball to catch it!', 2800);
            }
          },
        });
      });
      return;
    }

    if (tutorialStep === TUTORIAL_STEP.TRAINER_BATTLE) {
      closeTutorialOverlay();
      tutorialBanner.innerHTML = `<strong>Practice Trainer Battle</strong><span>Beat a Lv.5 Rattata to earn your rule card! Loss simply retries.</span><button type="button" class="pg-game-btn primary" id="pg-tut-trainer-btn">Battle Now</button>`;
      tutorialBanner.classList.add('visible');
      tutorialBanner.querySelector('#pg-tut-trainer-btn')?.addEventListener('click', () => {
        if (gameHud.isOverlayOpen()) return;
        const rattataId = resolveSpeciesId(engine.db, 'rattata');
        gameHud.startTrainerBattle('rival_oaks_lab_squirtle', 'building', undefined, undefined, {
          customEnemy: [{ speciesId: rattataId, level: 5, moves: [33] }],
          onFinished: (outcome) => {
            if (outcome === BattleOutcome.WON) {
              mpClient.sendTutorialAction('complete_trainer');
            } else {
              showToast('Team healed! Tap Battle Now to retry.', 2800);
            }
          },
        });
      });
      return;
    }

    if (tutorialStep === TUTORIAL_STEP.RULE_CARD) {
      tutorialBanner.classList.remove('visible');
      closeTutorialOverlay();
      const ruleText = formatRuleCardText(gameHud.getEventConfig().qualificationCutoff);
      const el = document.createElement('div');
      el.className = 'pg-onb-wait-overlay';
      el.innerHTML = `
        <div class="pg-onb-card">
          <h2>Event Rules &amp; Safety</h2>
          <p class="pg-rule-highlight">${ruleText}</p>
          <ul class="pg-safety-list">
            ${SAFETY_RULES.map((r) => `<li>${r}</li>`).join('')}
          </ul>
          <button type="button" class="pg-game-btn primary" id="pg-safety-agree">I agree</button>
        </div>
      `;
      app.appendChild(el);
      tutorialOverlayEl = el;
      el.querySelector('#pg-safety-agree')?.addEventListener('click', () => {
        mpClient.sendTutorialAction('agree_safety');
      });
      return;
    }

    if (tutorialStep === TUTORIAL_STEP.WAITING) {
      tutorialBanner.classList.remove('visible');
      if (eventReleased) {
        showLocationReleasePrompt();
        return;
      }
      closeTutorialOverlay();
      const el = document.createElement('div');
      el.className = 'pg-onb-wait-overlay';
      el.innerHTML = `
        <div class="pg-onb-card">
          <h2>Waiting for Start</h2>
          <p>Stay indoors on Wi-Fi until the organiser releases everyone. Location permission will be requested when the event starts.</p>
          <div class="pg-preload-wrap">
            <div class="pg-preload-bar"><div id="pg-preload-bar-fill" style="width:${latestPreload.pct}%"></div></div>
            <span id="pg-preload-text">${latestPreload.done ? `All ${latestPreload.total} assets ready` : `Loading game assets: ${latestPreload.loaded}/${latestPreload.total} (${latestPreload.pct}%)`}</span>
          </div>
          <div class="pg-wait-badge">${isLateJoiner ? 'Late joiner kit active (Lv.12 + 20 balls)' : 'Ready! Waiting for organiser signal...'}</div>
        </div>
      `;
      app.appendChild(el);
      tutorialOverlayEl = el;
    }
  };

  const openOnboarding = (mode: OnboardingMode) => {
    if (activeOnboarding) return;
    clearQueuedMovement();
    const initParams = getInitialOnboardingParams(isLateJoiner, gameHud.getEventConfig());
    activeOnboarding = new OnboardingScreen(
      app,
      engine,
      baker,
      activeProfile,
      mode,
      {
        onLiveAppearanceChange: (draft, baked) => {
          bakedAssets = baked;
          player.setCustomSheetCanvas(baked.bakedWalkCanvas);
          gameHud.setTrainerProfile(draft, baked, false);
        },
        onComplete: (saved, baked, completedMode) => {
          activeOnboarding = null;
          activeProfile = saved;
          bakedAssets = baked;
          player.setCustomSheetCanvas(baked.bakedWalkCanvas);
          if (completedMode === 'onboarding') {
            gameHud.resetNewGameForOnboarding(saved, isLateJoiner);
            mpClient.sendTutorialAction('pick_starter');
            showToast(
              isLateJoiner
                ? `Welcome, ${saved.name}! Late-joiner boost: Lv.${initParams.starterLevel} & ${initParams.startBalls} Poké Balls!`
                : `Welcome, ${saved.name}! Walk indoors to start practicing.`,
              2800
            );
          } else {
            gameHud.setTrainerProfile(saved, baked, false);
            showToast(`Updated Trainer Style (${saved.name})!`, 2400);
          }
        },
        onCancel: () => {
          activeOnboarding = null;
          bakedAssets = baker.bakeCharacterAssets(activeProfile);
          player.setCustomSheetCanvas(bakedAssets.bakedWalkCanvas);
          gameHud.setTrainerProfile(activeProfile, bakedAssets, false);
        },
      },
      initParams.starterLevel
    );
  };

  let inBattleOverlay = false;
  const updateZeroBallsBanner = () => {
    const totalBalls = getTotalCatchBalls(gameHud.bag);
    if (totalBalls > 0 || inBattleOverlay) {
      zeroBallsBanner.classList.remove('visible');
      return;
    }
    const bearing = computeBearingToNearestCentre(
      player.row,
      player.col,
      world.buildings,
      world.gps.metersPerTile,
      currentCamYawRad
    );
    if (bearing) {
      zeroBallsArrowEl.style.transform = `rotate(${Math.round(bearing.angleDeg)}deg)`;
      zeroBallsTextEl.textContent = `Refill at a centre (${bearing.distM}m)`;
    } else {
      zeroBallsArrowEl.style.transform = 'rotate(0deg)';
      zeroBallsTextEl.textContent = 'Refill at a centre';
    }
    zeroBallsBanner.classList.add('visible');
  };

  const gameHud: GameHud = new GameHud(app, engine, {
    onToast: showToast,
    onBattleStateChanged: (inBattle) => {
      inBattleOverlay = inBattle;
      if (inBattle) {
        heldDirs.length = 0;
        queuedDir = null;
        autoPath = [];
        encounterBanner.classList.remove('visible', 'alert');
      }
      dpad.style.display = !isDebugMode || inBattle || movementMode === 'gps' ? 'none' : 'grid';
      if (inBattle) actionBtn.classList.remove('visible');
      updateZeroBallsBanner();
      updateOutdoorHud();
    },
    onEncounterOfferChanged: (offer) => {
      if (offer && !inBattleOverlay) {
        encounterBanner.textContent = 'Something is here! Tap to battle';
        encounterBanner.classList.add('visible', 'alert');
      } else {
        encounterBanner.classList.remove('visible', 'alert');
      }
    },
    onInventoryChanged: () => {
      updateZeroBallsBanner();
      updateOutdoorHud();
    },
    onOpenCustomizer: () => openOnboarding('customize'),
    onTogglePocketMode: () => setPocketMode(!pocketOverlay.classList.contains('visible')),
    isPocketModeActive: () => pocketOverlay.classList.contains('visible'),
    getGpsLabel: () =>
      formatGpsQuality({
        mode: movementMode,
        status: gpsStatus,
        accuracyM: gpsLastAccuracyM,
        maxAccuracyM: gameHud.getEventConfig().gpsMaxAccuracyM ?? 25,
      }).label,
    getEventCode: () => mpClient.getEventCode(),
    onDisconnectForReset: () => mpClient.disconnect(),
  });
  gameHud.setSpriteBaker(baker);
  gameHud.setTrainerProfile(activeProfile, bakedAssets, activeProfile.hasCompletedOnboarding);
  baker.preloadAll(() => {
    if (!activeOnboarding) {
      bakedAssets = baker.bakeCharacterAssets(activeProfile);
      gameHud.setTrainerProfile(activeProfile, bakedAssets, false);
    }
  });

  const existingAuth = loadAuth();

  const refreshActionBtnVisibility = () => {
    if (isBlockingOverlayOpen()) {
      actionBtn.classList.remove('visible');
      return;
    }
    if (activeDoor || activeSign || activeNpc || activeRemotePlayer) actionBtn.classList.add('visible');
  };

  encounterBanner.addEventListener('click', () => {
    gameHud.acceptPendingEncounter();
  });
  btnHelp.addEventListener('click', () => {
    gameHud.openHelpPanel();
  });
  nextStepBtn.addEventListener('click', () => {
    if (latestNextStepKind === 'league') gameHud.openLeaguePanel();
    else if (latestNextStepKind === 'catch' || latestNextStepKind === 'train' || latestNextStepKind === 'gym' || latestNextStepKind === 'heal' || latestNextStepKind === 'refill') {
      gameHud.openMapPanel();
    }
  });

  // Fixed North-up 2.5D camera (debug orientation/spin/view toggles removed for player builds)
  let camZoom = 1.0;
  let camSnapNeeded = false;
  const currentCamYawRad = 0;
  const camTarget = new THREE.Vector3(player.renderCol + 0.5, 0.7, player.renderRow + 0.5);
  const camPos = new THREE.Vector3(player.renderCol + 0.5, 14.5, player.renderRow + 16.5);
  camera.position.copy(camPos);
  camera.lookAt(camTarget);

  gameHud.setMapWorld(world, () => ({
    row: player.row,
    col: player.col,
    facing: player.facing,
    cameraYawRad: currentCamYawRad,
  }));

  updateOutdoorHud = () => {
    const cfg = gameHud.getEventConfig();
    const earned = gameHud.getEarnedBadgeCount();
    const required = cfg.badgesRequired ?? 4;
    badgesBadge.textContent = `${earned}/${required} Badges`;
    badgesBadge.classList.toggle('qualified', earned >= required);

    cutoffBadge.textContent = formatCutoffCountdown(cfg.qualificationCutoff, gameHud.getServerNowMs());

    const gpsDisp = formatGpsQuality({
      mode: movementMode,
      status: gpsStatus,
      accuracyM: gpsLastAccuracyM,
      maxAccuracyM: cfg.gpsMaxAccuracyM ?? 25,
    });
    gpsBadge.textContent = gpsDisp.label;
    gpsBadge.className = `pg-hud-pill gps ${gpsDisp.tone}`;

    const next = gameHud.getNextStep();
    latestNextStepKind = next.kind;
    nextStepTagEl.textContent = next.label;
    nextStepTextEl.textContent = next.text;
    nextStepBtn.dataset.stepKind = next.kind;
    if (typeof next.angleDeg === 'number') {
      nextStepArrowEl.style.display = 'inline-block';
      nextStepArrowEl.style.transform = `rotate(${Math.round(next.angleDeg)}deg)`;
    } else {
      nextStepArrowEl.style.display = 'none';
    }
    hud.style.display = inBattleOverlay ? 'none' : 'flex';
  };
  window.setInterval(updateOutdoorHud, 1000);

  window.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      camZoom = Math.max(0.55, Math.min(2.6, camZoom + e.deltaY * 0.001));
    },
    { passive: false }
  );

  // Input state
  const heldDirs: Direction[] = [];
  let queuedDir: Direction | null = null;
  let autoPath: Direction[] = [];

  const pushDir = (dir: Direction) => {
    if (!isDebugMode || movementMode === 'gps') return;
    autoPath = [];
    queuedDir = dir;
    if (!heldDirs.includes(dir)) heldDirs.push(dir);
  };
  const popDir = (dir: Direction) => {
    const i = heldDirs.indexOf(dir);
    if (i !== -1) heldDirs.splice(i, 1);
  };

  const keyToDir: Record<string, Direction> = {
    ArrowDown: 'down',
    KeyS: 'down',
    ArrowUp: 'up',
    KeyW: 'up',
    ArrowLeft: 'left',
    KeyA: 'left',
    ArrowRight: 'right',
    KeyD: 'right',
  };

  let activeDoor: BuildingSpec | null = null;
  let activeSign: SignSpec | null = null;
  let activeNpc: NpcSpec | null = null;
  let activeRemotePlayer: RemotePlayerState | null = null;

  const mpClient = new MultiplayerClient({
    onConnectedChange: (online, count) => {
      if (online) {
        mpStatusBadge.textContent = `Online (${count})`;
        mpStatusBadge.classList.add('online');
        mpStatusBadge.classList.remove('offline');
      } else {
        mpStatusBadge.textContent = 'Offline';
        mpStatusBadge.classList.add('offline');
        mpStatusBadge.classList.remove('online');
      }
    },
    onAuthOk: (record, _activeMatchId, meta) => {
      gameHud.handleAuthOkSave(record.saveVersion, record.state);
      gameHud.syncGymCooldowns(record.cooldowns ?? {});
      gameHud.flushPendingGymResults();
      try {
        if (localStorageAdapter.getItem(RESYNC_FLAG_KEY) === '1') {
          localStorageAdapter.setItem(RESYNC_FLAG_KEY, '');
          showToast('Game reloaded and resynced with the server.', 3000);
        }
      } catch {
        // Ignore storage errors
      }
      if (meta) {
        eventReleased = meta.eventReleased;
        gameHud.setEventPaused(meta.eventPaused, meta.eventPauseReason);
      }
      isLateJoiner = Boolean(record.lateJoiner);
      const prevStep = tutorialStep;
      tutorialStep = record.tutorialStep;
      updateOutdoorHud();
      if (prevStep === TUTORIAL_STEP.WAITING && tutorialStep === TUTORIAL_STEP.DONE) {
        showLocationReleasePrompt();
      } else {
        renderTutorialStepUI();
      }
    },
    onTutorialUpdate: (msg) => {
      eventReleased = msg.released;
      isLateJoiner = msg.lateJoiner;
      if (msg.state && typeof msg.saveVersion === 'number') {
        gameHud.applyServerState(msg.state, msg.saveVersion);
      }
      if (msg.rewardApplied) {
        const parts: string[] = [];
        if (msg.rewardApplied.pokeBalls) parts.push(`+${msg.rewardApplied.pokeBalls} Poké Balls`);
        if (msg.rewardApplied.potions) parts.push(`+${msg.rewardApplied.potions} Potions`);
        if (parts.length > 0) showToast(`Tutorial reward: ${parts.join(', ')}!`, 2800);
      }
      const wasWaitingOrRules =
        tutorialStep === TUTORIAL_STEP.WAITING || tutorialStep === TUTORIAL_STEP.RULE_CARD;
      tutorialStep = msg.tutorialStep;
      if (msg.released && wasWaitingOrRules && tutorialStep === TUTORIAL_STEP.DONE) {
        showLocationReleasePrompt();
      } else {
        renderTutorialStepUI();
      }
    },
    onConfigUpdate: (msg) => {
      eventReleased = msg.eventReleased;
      gameHud.setEventConfig(msg.config);
      gameHud.setEventPaused(msg.eventPaused, msg.pauseReason ?? null);
      gpsFilter.configure({
        maxAccuracyM: msg.config.gpsMaxAccuracyM,
        minMoveM: msg.config.gpsMinMoveM,
      });
      clientSpeedTracker.configure(msg.config.speedLockKmh, 15_000);
    },
    onCooldownsUpdate: (cooldowns) => gameHud.syncGymCooldowns(cooldowns),
    onBadgeRevoked: (msg) => gameHud.handleBadgeRevoked(msg),
    onSaveOk: (version) => {
      gameHud.handleSaveOk(version);
    },
    onSaveConflict: (version, serverState) => {
      gameHud.handleSaveConflict(version, serverState);
    },
    onSaveRejected: () => {
      gameHud.handleSaveRejected();
    },
    onAuthFailed: (message) => {
      showJoinOverlay(message);
    },
    onStateSync: (serverState, msg) => {
      gameHud.applyServerState(serverState, mpClient.getRecord()?.saveVersion ?? 0, msg);
    },
    onPositionCorrected: (row, col, facing) => {
      player.snapTo(row, col, world);
      player.setFacing(facing);
      updateTileStatus();
    },
    onPositionUpdate: (msg) => handleServerPositionUpdate(msg),
    onModeUpdate: (mode, expiresAt) => applyMovementMode(mode, expiresAt),
    onRemotePlayersChanged: (players) => {
      built.syncRemotePlayers(players, baker);
      gameHud.handleRemotePlayersChanged();
      updateTileStatus();
    },
    onPvpInvite: (fromName, challengeId, expiresAt) => {
      gameHud.handlePvpInvite(fromName, challengeId, expiresAt);
    },
    onPvpTeamSelect: (msg) => gameHud.handlePvpTeamSelect(msg),
    onPvpMatchStart: (msg) => gameHud.handlePvpMatchStart(msg),
    onPvpTurnResult: (msg) => void gameHud.handlePvpTurnResult(msg),
    onPvpSwitchUpdate: (msg) => void gameHud.handlePvpSwitchUpdate(msg),
    onPvpState: (msg) => gameHud.handlePvpState(msg),
    onRuleError: (msg) => showToast(msg, 2400),
    onConfig: (config, serverNow) => {
      gameHud.setEventConfig(config);
      gameHud.setServerClockOffset(serverNow);
      gpsFilter.configure({
        maxAccuracyM: config.gpsMaxAccuracyM,
        minMoveM: config.gpsMinMoveM,
      });
      clientSpeedTracker.configure(config.speedLockKmh, 15_000);
    },
    onGymTicket: (ticket) => gameHud.handleGymTicket(ticket),
    onGymDenied: (reason) => gameHud.handleGymDenied(reason),
    onBadgeGranted: (msg) => gameHud.handleBadgeGranted(msg),
    onGymLossRecorded: (msg) => gameHud.handleGymLossRecorded(msg),
    onGymError: (code, message) => gameHud.handleGymError(code, message),
    onLeagueUpdate: (msg) => gameHud.handleLeagueUpdate(msg),
  });
  gameHud.setSaveSyncSender((version, state) => {
    mpClient.sendStateSync(state, version);
  });
  gameHud.setGymSenders(
    (code) => mpClient.sendGymEnter(code),
    (ticketId, won) => mpClient.sendGymResult(ticketId, won),
    () => mpClient.isConnected()
  );
  gameHud.setPvpSenders({
    sendChallenge: (targetPlayerId) => mpClient.sendChallenge(targetPlayerId),
    sendReply: (challengeId, accept) => mpClient.sendPvpReply(challengeId, accept),
    sendTeam: (matchId, partyIdx) => mpClient.sendPvpTeam(matchId, partyIdx),
    sendAction: (matchId, turn, action) => mpClient.sendPvpAction(matchId, turn, action),
    sendSwitch: (matchId, partyIdx) => mpClient.sendPvpSwitch(matchId, partyIdx),
    isOnline: () => mpClient.isConnected(),
    getRemotePlayers: () => mpClient.getRemotePlayers(),
    getPlayerPos: () => ({ row: player.row, col: player.col }),
  });
  gameHud.setLeagueSenders({
    sendCheckin: (code) => mpClient.sendLeagueCheckin(code),
    sendTeam: (picks) => mpClient.sendLeagueTeam(picks),
    isOnline: () => mpClient.isConnected(),
  });

  const showJoinOverlay = (notice?: string) => {
    clearQueuedMovement();
    if (joinOverlayEl) {
      const errEl = joinOverlayEl.querySelector('#pg-join-error');
      if (errEl && notice) errEl.textContent = notice;
      return;
    }
    const overlay = document.createElement('div');
    overlay.id = 'pg-join-overlay';
    overlay.className = 'pg-join-overlay';
    overlay.innerHTML = `
      <form class="pg-join-card" id="pg-join-form" autocomplete="off">
        <h2>JOIN POKEGRID</h2>
        <p class="pg-join-sub">Enter the 6-character code on your event slip and your trainer name. Re-entering your code recovers progress on a new phone.</p>
        <div id="pg-join-warn-slot"></div>
        <label class="pg-join-label" for="pg-join-code">EVENT CODE</label>
        <input id="pg-join-code" class="pg-join-input pg-join-code" type="text" maxlength="6" placeholder="ABC234" required />
        <label class="pg-join-label" for="pg-join-name">TRAINER NAME</label>
        <input id="pg-join-name" class="pg-join-input" type="text" maxlength="16" placeholder="ASH" value="${activeProfile.name || ''}" required />
        <div id="pg-join-error" class="pg-join-error" role="alert"></div>
        <button type="submit" class="pg-join-submit" id="pg-join-submit">JOIN EVENT</button>
      </form>
    `;
    app.appendChild(overlay);
    joinOverlayEl = overlay;

    if (inAppLabel) {
      const slot = overlay.querySelector('#pg-join-warn-slot');
      if (slot instanceof HTMLElement) renderInAppWarning(slot, false);
    }

    const codeInput = overlay.querySelector<HTMLInputElement>('#pg-join-code')!;
    const nameInput = overlay.querySelector<HTMLInputElement>('#pg-join-name')!;
    const errEl = overlay.querySelector<HTMLElement>('#pg-join-error')!;
    const submitBtn = overlay.querySelector<HTMLButtonElement>('#pg-join-submit')!;
    if (notice) errEl.textContent = notice;

    codeInput.addEventListener('input', () => {
      codeInput.value = codeInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    });

    overlay.querySelector('#pg-join-form')!.addEventListener('submit', (ev) => {
      ev.preventDefault();
      errEl.textContent = '';
      submitBtn.disabled = true;
      submitBtn.textContent = 'JOINING...';
      void joinWithCode(codeInput.value, nameInput.value)
        .then((res) => {
          if (!res.ok || !res.playerId || !res.token) {
            errEl.textContent = res.message ?? 'Could not join.';
            submitBtn.disabled = false;
            submitBtn.textContent = 'JOIN EVENT';
            return;
          }
          if (res.name) {
            activeProfile = { ...activeProfile, name: res.name };
            saveTrainerProfile(activeProfile);
            gameHud.setTrainerProfile(activeProfile, bakedAssets, false);
          }
          mpClient.setCredentials({ playerId: res.playerId, token: res.token });
          overlay.remove();
          joinOverlayEl = null;
          showToast(
            res.recovered ? `Session recovered for ${res.name ?? 'Trainer'}!` : `Joined as ${res.name ?? 'Trainer'}!`,
            2600
          );
          mpClient.connect(activeProfile, gameHud.store.state, player.row, player.col, player.facing);
        })
        .catch(() => {
          errEl.textContent = 'Network error. Check your connection and try again.';
          submitBtn.disabled = false;
          submitBtn.textContent = 'JOIN EVENT';
        });
    });
  };

  if (existingAuth) {
    mpClient.connect(activeProfile, gameHud.store.state, player.row, player.col, player.facing);
  } else {
    showJoinOverlay();
  }

  const triggerInteract = () => {
    if (activeDoor) {
      if (speedLocked && gameHud.getGymForBuilding(activeDoor.id)) {
        showToast('Slow down! Gym entry is paused while the speed lock is active.', 2800);
        return;
      }
      actionBtn.classList.remove('visible');
      gameHud.interactDoor(activeDoor);
    } else if (activeRemotePlayer) {
      actionBtn.classList.remove('visible');
      mpClient.sendChallenge(activeRemotePlayer.playerId);
      showToast(`Challenged ${activeRemotePlayer.name} to PVP!`);
    } else if (activeNpc) {
      actionBtn.classList.remove('visible');
      gameHud.interactNpc(activeNpc);
    } else if (activeSign) {
      actionBtn.classList.remove('visible');
      gameHud.showDialogue(`SIGNPOST: "${activeSign.label}"`);
    }
  };

  actionBtn.addEventListener('click', triggerInteract);

  window.addEventListener('keydown', (e) => {
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;

    if (isBlockingOverlayOpen()) return;

    const d = keyToDir[e.code];
    if (d) {
      e.preventDefault();
      pushDir(d);
    } else if (e.code === 'KeyE' || e.code === 'Enter' || e.code === 'Space') {
      if (activeDoor || activeSign) {
        e.preventDefault();
        triggerInteract();
      }
    }
  });

  window.addEventListener('keyup', (e) => {
    const d = keyToDir[e.code];
    if (d) popDir(d);
  });

  dpad.querySelectorAll<HTMLButtonElement>('button[data-dir]').forEach((btn) => {
    const d = btn.dataset.dir as Direction;
    const start = (ev: Event) => {
      ev.preventDefault();
      if (isBlockingOverlayOpen()) return;
      pushDir(d);
    };
    const stop = () => popDir(d);
    btn.addEventListener('pointerdown', start);
    btn.addEventListener('pointerup', stop);
    btn.addEventListener('pointerleave', stop);
    btn.addEventListener('pointercancel', stop);
  });

  // Ground raycasting: click-to-walk in manual mode
  const raycaster = new THREE.Raycaster();
  const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const pickTileFromPointer = (clientX: number, clientY: number): [number, number] | null => {
    const rect = renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1
    );
    raycaster.setFromCamera(ndc, camera);
    const hit = new THREE.Vector3();
    if (!raycaster.ray.intersectPlane(groundPlane, hit)) return null;
    return [Math.floor(hit.z), Math.floor(hit.x)];
  };

  renderer.domElement.addEventListener('click', (e) => {
    if (isBlockingOverlayOpen()) return;
    if (movementMode === 'gps') return;
    const tile = pickTileFromPointer(e.clientX, e.clientY);
    if (!tile) return;
    if (tutorialStep === TUTORIAL_STEP.INDOOR_WALK) {
      const radius = gameHud.getEventConfig().tutorialAreaRadius ?? 4;
      if (!isInsideTutorialArea(tile[0], tile[1], world.playerStart, radius)) {
        showToast('Stay inside the indoor tutorial area for now.', 2000);
        return;
      }
    }
    const path = findWalkablePath(player.row, player.col, tile[0], tile[1], world);
    if (path.length > 0) {
      autoPath = path;
    }
  });

  // Live GPS pipeline: watchPosition -> filter -> rate-limited sendPosition
  let gpsWatchId: number | null = null;
  let gpsPendingTimer: number | null = null;
  let gpsPendingAccuracy = 25;

  const showGpsPermissionHelp = () => {
    let panel = document.getElementById('pg-gps-help');
    if (panel) {
      panel.classList.add('visible');
      return;
    }
    panel = document.createElement('div');
    panel.id = 'pg-gps-help';
    panel.className = 'pg-gps-help';
    panel.innerHTML = `
      <div class="pg-gps-help-card">
        <h3>Location permission needed</h3>
        <p><strong>Android Chrome:</strong> tap the lock icon in the address bar → Permissions → Location → Allow, then reload.</p>
        <p><strong>iOS Safari:</strong> tap <em>aA</em> → Website Settings → Location → Allow, then reload.</p>
        <p>Still stuck? <strong>Find an organiser</strong> for a temporary manual mode grant.</p>
        <button type="button" id="pg-gps-help-close" class="pg-tap-target">Close</button>
      </div>
    `;
    app.appendChild(panel);
    panel.querySelector('#pg-gps-help-close')?.addEventListener('click', () => panel?.classList.remove('visible'));
  };

  const flushGpsPending = () => {
    const flushed = gpsFilter.flushPending(Date.now());
    if (flushed?.sendNow && flushed.lat !== undefined && flushed.lon !== undefined) {
      mpClient.sendPosition(flushed.lat, flushed.lon, gpsPendingAccuracy);
    }
  };

  const handleGpsPosition = (pos: GeolocationPosition) => {
    const nowMs = Date.now();
    const acc = pos.coords.accuracy;
    const maxAcc = gameHud.getEventConfig().gpsMaxAccuracyM ?? 25;
    gpsStatus = 'ok';
    gpsLastAccuracyM = acc;
    const res = gpsFilter.ingest({
      lat: pos.coords.latitude,
      lon: pos.coords.longitude,
      accuracy: acc,
      tsMs: nowMs,
    });
    if (!res.accepted && res.reason === 'accuracy') {
      updateOutdoorHud();
      return;
    }
    if (!res.accepted && res.reason === 'rate_limit') {
      gpsPendingAccuracy = Math.min(acc, maxAcc);
    }
    updateOutdoorHud();
    if (res.sendNow && res.lat !== undefined && res.lon !== undefined) {
      gpsPendingAccuracy = Math.min(acc, maxAcc);
      const speed = clientSpeedTracker.recordPosition(res.lat, res.lon, nowMs);
      applySpeedLocked(speed.locked);
      mpClient.sendPosition(res.lat, res.lon, gpsPendingAccuracy);
    }
  };

  startGpsWatch = () => {
    if (gpsWatchId !== null) return;
    if (!window.isSecureContext) {
      gpsStatus = 'blocked';
      updateOutdoorHud();
      showToast('Mobile GPS requires HTTPS. Open the event link on a secure https:// page.', 4000);
      return;
    }
    if (!('geolocation' in navigator)) {
      gpsStatus = 'blocked';
      updateOutdoorHud();
      showToast('GPS is unavailable in this browser, so find an organiser for manual mode.', 3200);
      return;
    }
    gpsActive = true;
    gpsStatus = 'waiting';
    gpsFilter.reset();
    clientSpeedTracker.recordStill();
    updateOutdoorHud();
    void wakeLock.setNeeded(true);
    const onGpsErr = (err: GeolocationPositionError) => {
      gpsStatus = 'blocked';
      if (gpsWatchId !== null) navigator.geolocation.clearWatch(gpsWatchId);
      gpsWatchId = null;
      gpsActive = false;
      updateOutdoorHud();
      void wakeLock.setNeeded(pocketOverlay.classList.contains('visible'));
      if (err.code === 1) showGpsPermissionHelp();
      else if (err.code === 2) showToast('GPS signal was lost, so step outside into open sky and wait.', 4000);
      else showToast('GPS timed out, so stay still outdoors for a moment or ask an organiser.', 4000);
    };
    // Trigger immediate prompt directly inside tap handler, then continue watching
    navigator.geolocation.getCurrentPosition(handleGpsPosition, onGpsErr, {
      enableHighAccuracy: true,
      maximumAge: 3000,
      timeout: 12000,
    });
    gpsWatchId = navigator.geolocation.watchPosition(handleGpsPosition, onGpsErr, {
      enableHighAccuracy: true,
      maximumAge: 3000,
      timeout: 15000,
    });
    if (gpsPendingTimer !== null) window.clearInterval(gpsPendingTimer);
    gpsPendingTimer = window.setInterval(flushGpsPending, 500);
  };

  stopGpsWatch = () => {
    if (gpsWatchId !== null && 'geolocation' in navigator) {
      navigator.geolocation.clearWatch(gpsWatchId);
    }
    gpsWatchId = null;
    if (gpsPendingTimer !== null) {
      window.clearInterval(gpsPendingTimer);
      gpsPendingTimer = null;
    }
    gpsActive = false;
    gpsFilter.reset();
    clientSpeedTracker.recordStill();
    gpsStatus = movementMode === 'gps' ? 'waiting' : 'manual';
    updateOutdoorHud();
    void wakeLock.setNeeded(pocketOverlay.classList.contains('visible'));
  };

  const updateTileStatus = () => {
    const sem = world.grid[player.row * world.width + player.col];
    const zoneLabel = SEM_LABELS[sem] ?? 'Zone';
    gameHud.updateZoneBanner(zoneLabel, player.row, player.col, player.facing);
    gameHud.setOverworldMusic(sem);
    updateZeroBallsBanner();
    updateOutdoorHud();

    activeDoor = doorAt.get(tileKey(player.row, player.col)) ?? null;
    if (activeDoor) {
      doorHighlightMesh.position.set(activeDoor.doorCol + 0.5, 0.035, activeDoor.doorRow + 1.5);
      doorHighlightMesh.visible = true;
    } else {
      doorHighlightMesh.visible = false;
    }

    // Check facing/adjacent wooden signpost, NPCs & online remote players
    activeSign = findAdjacentSign(player.row, player.col, signAt);
    activeNpc = findAdjacentNpc(player.row, player.col, npcAt);
    activeRemotePlayer =
      mpClient
        .getRemotePlayers()
        .find((rp) => Math.max(Math.abs(rp.row - player.row), Math.abs(rp.col - player.col)) <= 3) ?? null;

    if (activeDoor) {
      const gym = gameHud.getGymForBuilding(activeDoor.id);
      const rawLabel = gym ? gym.name : activeDoor.name;
      const label = rawLabel.length > 26 ? `${rawLabel.slice(0, 25)}…` : rawLabel;
      actionBtn.textContent = `[E] ${label}`;
      refreshActionBtnVisibility();
    } else if (activeRemotePlayer) {
      actionBtn.textContent = `[E] PVP: ${activeRemotePlayer.name}`;
      refreshActionBtnVisibility();
    } else if (activeNpc) {
      const verb = activeNpc.role === 'trainer' ? 'Battle' : 'Talk';
      actionBtn.textContent = `[E] ${verb}: ${activeNpc.name}`;
      refreshActionBtnVisibility();
    } else if (activeSign) {
      actionBtn.textContent = '[E] Read Sign';
      refreshActionBtnVisibility();
    } else {
      actionBtn.classList.remove('visible');
    }
  };

  const fadeAndSnapTo = (row: number, col: number) => {
    renderer.domElement.style.transition = 'opacity 140ms ease';
    renderer.domElement.style.opacity = '0.15';
    window.setTimeout(() => {
      player.snapTo(row, col, world);
      camSnapNeeded = true;
      updateTileStatus();
      renderer.domElement.style.opacity = '1';
    }, 150);
  };

  handleServerPositionUpdate = (msg) => {
    if (msg.outOfBounds) {
      const direction = msg.outOfBoundsDirection ?? 'outside the map';
      const back = msg.returnDirection ?? 'inside';
      const oobMsg = msg.warning ?? `You left the play area (${direction}). Head ${back} to return.`;
      oobBanner.textContent = oobMsg;
      oobBanner.classList.add('visible');
      showToast(oobMsg, 4200);
    } else {
      oobBanner.classList.remove('visible');
    }
    applySpeedLocked(msg.speedLocked, msg.warning);

    const action = getGpsArrivalAction(player.row, player.col, msg.row, msg.col, world, 15);
    if (action.kind === 'stay') {
      updateTileStatus();
      return;
    }
    if (action.kind === 'jump') {
      // Over 15 tiles: fade and jump (no encounter distance counts for a jump)
      fadeAndSnapTo(msg.row, msg.col);
      return;
    }
    if (action.path.length > 0) {
      const dirs: Direction[] = [];
      let pr = player.row;
      let pc = player.col;
      for (const pt of action.path) {
        const mv = movementDeltaToDirection(pt.row - pr, pt.col - pc);
        if (mv) dirs.push(mv.dir);
        pr = pt.row;
        pc = pt.col;
      }
      autoPath = dirs;
    }
    if (movementMode === 'gps' && !speedLocked) {
      const distMeters = action.distTiles * world.gps.metersPerTile;
      gameHud.handleGpsMoveEncounter(
        msg.row,
        msg.col,
        distMeters,
        isOnOrAdjacentToGrass(msg.row, msg.col, world),
        Date.now()
      );
    }
    updateTileStatus();
  };

  updateTileStatus();

  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });

  // Main render & fixed-smooth game loop
  let prevTime = performance.now();
  const animate = (now: number) => {
    requestAnimationFrame(animate);
    const dt = Math.min(0.05, (now - prevTime) / 1000);
    prevTime = now;

    if (!player.isMoving() && !isBlockingOverlayOpen()) {
      const rawScreenDir =
        movementMode === 'gps'
          ? null
          : heldDirs.length > 0
            ? heldDirs[heldDirs.length - 1]
            : null;
      const nextDir = rawScreenDir
        ? screenDirToGridDir(rawScreenDir, currentCamYawRad)
        : (queuedDir && movementMode !== 'gps'
            ? screenDirToGridDir(queuedDir, currentCamYawRad)
            : autoPath.shift());
      queuedDir = null;
      if (nextDir) {
        let allowStep = true;
        if (tutorialStep === TUTORIAL_STEP.INDOOR_WALK) {
          const delta: Record<Direction, [number, number]> = {
            down: [1, 0],
            up: [-1, 0],
            left: [0, -1],
            right: [0, 1],
          };
          const [dr, dc] = delta[nextDir];
          const radius = gameHud.getEventConfig().tutorialAreaRadius ?? 4;
          if (!isInsideTutorialArea(player.row + dr, player.col + dc, world.playerStart, radius)) {
            allowStep = false;
            player.setFacing(nextDir);
          }
        }
        if (allowStep) player.tryStep(nextDir, world);
      }
    }

    const { finishedStep } = player.update(dt);
    if (finishedStep) {
      gameHud.recordStep();
      updateTileStatus();
      if (movementMode === 'manual') {
        mpClient.sendMove(player.row, player.col, player.facing);
        if (tutorialStep === TUTORIAL_STEP.INDOOR_WALK) {
          tutorialWalkCount += 1;
          const target = gameHud.getEventConfig().tutorialWalkSteps ?? 3;
          if (tutorialWalkCount >= target) {
            mpClient.sendTutorialAction('complete_walk');
          } else {
            renderTutorialStepUI();
          }
        } else if (tutorialStep === TUTORIAL_STEP.LEGACY_DONE || tutorialStep === TUTORIAL_STEP.DONE) {
          const sem = world.grid[player.row * world.width + player.col];
          gameHud.handleManualStepEncounter(player.row, player.col, sem, Date.now());
        }
      }
    }
    gameHud.tickEncounters(Date.now());

    // Fixed North-up billboard tracking & camera follow
    built.setBillboardYaw(currentCamYawRad);
    player.setCameraYaw(currentCamYawRad);
    if (zeroBallsBanner.classList.contains('visible')) {
      updateZeroBallsBanner();
    }

    const px = player.renderCol + 0.5;
    const pz = player.renderRow + 0.5;
    const distXZ = 15.8 * camZoom;
    const distY = 14.5 * camZoom;
    const lookAhead = 1.0;

    const desiredTarget = new THREE.Vector3(px, 0.7, pz - lookAhead);
    const desiredPos = new THREE.Vector3(px, distY, pz + distXZ);

    if (camSnapNeeded) {
      camTarget.copy(desiredTarget);
      camPos.copy(desiredPos);
      camSnapNeeded = false;
    } else {
      const lerpFactor = 1 - Math.exp(-10 * dt);
      camTarget.lerp(desiredTarget, lerpFactor);
      camPos.lerp(desiredPos, lerpFactor);
    }
    camera.position.copy(camPos);
    camera.lookAt(camTarget);

    if (!joinOverlayEl && !activeIntro && !activeOnboarding && !tutorialOverlayEl) {
      renderer.render(scene, camera);
    }
  };

  requestAnimationFrame(animate);
}

bootstrap().catch((err) => {
  console.error(err);
  const app = document.getElementById('app');
  if (app) {
    const msg = formatActionableError(
      err instanceof Error ? err.message : 'The game could not load.',
      'Check your connection and tap Reload.'
    );
    app.innerHTML = `<div class="pg-error-screen" role="alert"><div class="pg-error-card"><h2>Could not load PokeGrid</h2><p>${msg}</p><div class="pg-error-actions"><button type="button" class="fr-cmd-btn primary pg-tap-target" id="pg-boot-reload">Reload</button></div></div></div>`;
    app.querySelector('#pg-boot-reload')?.addEventListener('click', () => window.location.reload());
  }
});
