import './style.css';
import * as THREE from 'three';
import { AdminEditor } from './adminEditor';
import { FireRedEngine, type FireRedDatabase } from './engine/fireredEngine';
import { GameHud } from './gameHud';
import { compassDegToMapDirection, latLonToGrid, movementDeltaToDirection } from './gps';
import { IntroScreen } from './introScreen';
import { OnboardingScreen, type OnboardingMode } from './onboardingScreen';
import { PlayerController } from './player';
import { SpriteBaker } from './spriteBaker';
import { MultiplayerClient, detectInAppBrowser, joinWithCode, loadAuth, type RemotePlayerState } from './net/mpClient';
import { loadAllAssetTextures } from './textures';
import { loadTrainerProfile, saveTrainerProfile, type TrainerProfile } from './trainerProfile';
import {
  type BuildingSpec,
  type Direction,
  type NpcSpec,
  type SignSpec,
  type WorldData,
} from './types';
import {
  DIR_ANGLE,
  DIR_SHORT,
  doorKey,
  findAdjacentNpc,
  findAdjacentSign,
  findNearestWalkable,
  findWalkablePath,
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
import { buildWorldScene } from './worldBuilder';

async function bootstrap(): Promise<void> {
  const app = document.getElementById('app');
  if (!app) throw new Error('Missing #app root');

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

  // UI Overlay (Compact Mobile-Ready Top Controls beneath FireRed Zone Banner)
  const isCompactViewport = window.innerWidth < 680;
  const hud = document.createElement('div');
  hud.className = 'hud-top';
  hud.innerHTML = `
    <div class="panel compact-tools">
      <div class="panel-summary-row">
        <button id="btn-gps" class="btn">GPS: Off</button>
        <button id="btn-gyro" class="btn">Gyro: Off</button>
        <button id="btn-tools-toggle" class="btn">${isCompactViewport ? '⚙ Tools ▾' : '⚙ Tools ▴'}</button>
        <span id="mp-status-badge" class="mp-status-badge offline" aria-live="polite">Offline</span>
        <span id="zone-pill" style="display:none;">Street</span>
        <span id="coords-line" style="display:none;">Grid (0, 0)</span>
      </div>
      <div id="tools-drawer" class="controls-row ${isCompactViewport ? 'collapsed' : ''}">
        <button id="btn-view" class="btn">View: 2.5D</button>
        <button id="btn-orient" class="btn">Orient: Fixed</button>
        <button id="btn-rot-l" class="btn" title="Rotate World Left (Q)">⟲</button>
        <button id="btn-rot-r" class="btn" title="Rotate World Right (R)">⟳</button>
        <button id="btn-center" class="btn">Spawn</button>
        <button id="btn-pokecenter" class="btn">PokéCenter</button>
        <button id="btn-battle-test" class="btn">Wild Battle</button>
        <button id="btn-admin" class="btn">Admin Editor</button>
      </div>
    </div>
  `;
  app.appendChild(hud);

  const encounterBanner = document.createElement('button');
  encounterBanner.className = 'encounter-banner';
  encounterBanner.textContent = 'Something is here!';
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
  app.appendChild(toast);

  const actionBtn = document.createElement('button');
  actionBtn.className = 'action-btn';
  app.appendChild(actionBtn);

  const dpad = document.createElement('div');
  dpad.className = 'dpad';
  dpad.innerHTML = `
    <div class="empty"></div>
    <button data-dir="up" aria-label="Walk North">▲</button>
    <div class="empty"></div>
    <button data-dir="left" aria-label="Walk West">◀</button>
    <div class="empty"></div>
    <button data-dir="right" aria-label="Walk East">▶</button>
    <div class="empty"></div>
    <button data-dir="down" aria-label="Walk South">▼</button>
    <div class="empty"></div>
  `;
  app.appendChild(dpad);

  const zonePill = document.getElementById('zone-pill')!;
  const coordsLine = document.getElementById('coords-line')!;
  const mpStatusBadge = document.getElementById('mp-status-badge')!;
  const btnToolsToggle = document.getElementById('btn-tools-toggle')!;
  const toolsDrawer = document.getElementById('tools-drawer')!;
  const btnView = document.getElementById('btn-view')!;
  const btnOrient = document.getElementById('btn-orient')!;
  const btnRotL = document.getElementById('btn-rot-l')!;
  const btnRotR = document.getElementById('btn-rot-r')!;
  const btnGps = document.getElementById('btn-gps')!;
  const btnGyro = document.getElementById('btn-gyro')!;
  const btnCenter = document.getElementById('btn-center')!;
  const btnPokecenter = document.getElementById('btn-pokecenter')!;
  const btnBattleTest = document.getElementById('btn-battle-test')!;
  const btnAdmin = document.getElementById('btn-admin')!;

  let toastTimer: number | undefined;
  const showToast = (msg: string, durationMs = 2600) => {
    toast.textContent = msg;
    toast.classList.add('visible');
    if (toastTimer !== undefined) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toast.classList.remove('visible'), durationMs);
  };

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
  let pendingIntroOrOnboard: (() => void) | null = null;

  const isBlockingOverlayOpen = () =>
    gameHud.isOverlayOpen() || Boolean(joinOverlayEl || activeIntro || activeOnboarding);

  const clearQueuedMovement = () => {
    heldDirs.length = 0;
    queuedDir = null;
    autoPath = [];
  };

  const startIntroOrOnboard = () => {
    if (window.location.hash.includes('admin')) return;
    const forceOnboard = window.location.search.includes('onboard=1');
    const shouldOnboard = !activeProfile.hasCompletedOnboarding || forceOnboard;
    if (!window.location.search.includes('nointro')) {
      clearQueuedMovement();
      activeIntro = new IntroScreen(app, engine, () => {
        activeIntro = null;
        if (shouldOnboard) {
          openOnboarding('onboarding');
        } else {
          showToast(`Welcome back, ${activeProfile.name}!`, 1800);
        }
      });
    } else if (shouldOnboard) {
      openOnboarding('onboarding');
    }
  };

  const openOnboarding = (mode: OnboardingMode) => {
    if (activeOnboarding) return;
    clearQueuedMovement();
    activeOnboarding = new OnboardingScreen(app, engine, baker, activeProfile, mode, {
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
        gameHud.setTrainerProfile(saved, baked, completedMode === 'onboarding');
        mpClient?.sendProfileUpdate(saved);
        showToast(
          completedMode === 'onboarding'
            ? `Welcome, ${saved.name}! Go explore PokéGrid!`
            : `Updated Trainer Style (${saved.name})!`,
          2400
        );
      },
      onCancel: () => {
        activeOnboarding = null;
        bakedAssets = baker.bakeCharacterAssets(activeProfile);
        player.setCustomSheetCanvas(bakedAssets.bakedWalkCanvas);
        gameHud.setTrainerProfile(activeProfile, bakedAssets, false);
      },
    });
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

  const gameHud = new GameHud(app, engine, {
    onToast: showToast,
    onBattleStateChanged: (inBattle) => {
      inBattleOverlay = inBattle;
      if (inBattle) {
        heldDirs.length = 0;
        queuedDir = null;
        autoPath = [];
        encounterBanner.classList.remove('visible', 'alert');
      }
      dpad.style.display = inBattle ? 'none' : 'grid';
      if (inBattle) actionBtn.classList.remove('visible');
      updateZeroBallsBanner();
    },
    onEncounterOfferChanged: (offer) => {
      if (offer && !inBattleOverlay) {
        encounterBanner.textContent = 'Something is here!';
        encounterBanner.classList.add('visible', 'alert');
      } else {
        encounterBanner.classList.remove('visible', 'alert');
      }
    },
    onInventoryChanged: () => updateZeroBallsBanner(),
    onOpenCustomizer: () => openOnboarding('customize'),
  });
  gameHud.setTrainerProfile(activeProfile, bakedAssets, activeProfile.hasCompletedOnboarding);
  baker.preloadAll(() => {
    if (!activeOnboarding) {
      bakedAssets = baker.bakeCharacterAssets(activeProfile);
      gameHud.setTrainerProfile(activeProfile, bakedAssets, false);
    }
  });

  const existingAuth = loadAuth();
  if (existingAuth) {
    startIntroOrOnboard();
  } else {
    pendingIntroOrOnboard = startIntroOrOnboard;
  }

  const refreshActionBtnVisibility = () => {
    if (isBlockingOverlayOpen()) {
      actionBtn.classList.remove('visible');
      return;
    }
    if (activeDoor || activeSign || activeNpc || activeRemotePlayer) actionBtn.classList.add('visible');
  };

  btnToolsToggle.addEventListener('click', () => {
    const collapsed = toolsDrawer.classList.toggle('collapsed');
    btnToolsToggle.textContent = collapsed ? '⚙ Tools ▾' : '⚙ Tools ▴';
  });

  btnBattleTest.addEventListener('click', () => gameHud.startWildEncounter());
  encounterBanner.addEventListener('click', () => {
    gameHud.acceptPendingEncounter();
  });

  gameHud.bindCompassAction(() => {
    btnOrient.click();
    gameHud.setCompassActive(paperMarioSpin, paperMarioSpin ? 'SPIN ON' : 'SPIN');
  });

  let admin!: AdminEditor;
  const syncAdminButton = () => {
    btnAdmin.classList.toggle('active', admin.enabled);
    btnAdmin.textContent = admin.enabled ? 'Exit Admin' : 'Admin Editor';
    gameHud.setDockVisible(!admin.enabled);
  };
  admin = new AdminEditor(world, built, scene, {
    onWorldChanged: () => {
      rebuildInteractiveIndexes();
      updateTileStatus();
    },
    showToast,
    onResetRequested: async () => {
      const freshRes = await fetch('/world.json', { cache: 'no-store' });
      const fresh: WorldData = await freshRes.json();
      admin.applySnapshot({
        grid: fresh.grid,
        collision: fresh.collision,
        buildings: fresh.buildings,
        trees: fresh.trees,
        fences: fresh.fences,
        signs: fresh.signs,
      });
    },
  });

  const cachedDraft = AdminEditor.loadCachedDraft();
  if (cachedDraft) {
    admin.applySnapshot(cachedDraft);
  }

  btnAdmin.addEventListener('click', () => {
    admin.setEnabled(!admin.enabled);
    syncAdminButton();
    if (admin.enabled) {
      showToast('Admin Editor active — paint terrain or stamp buildings/props', 2600);
    }
  });
  // Keep HUD button synced when drawer Done button closes editor
  document.getElementById('adm-close')?.addEventListener('click', () => syncAdminButton());
  if (window.location.hash.includes('admin')) {
    admin.setEnabled(true);
    syncAdminButton();
  }

  // Camera & Paper Mario World Orientation state
  let topDownMode = false;
  let camZoom = 1.0;
  let camSnapNeeded = false;
  let paperMarioSpin = false;
  let manualYawDeg = 0; // camera yaw degrees (-90 = camera west looking east)
  let liveWorldHeadingDeg = 0;
  let currentCamYawRad = 0;
  const camTarget = new THREE.Vector3(player.renderCol + 0.5, 0.7, player.renderRow + 0.5);
  const camPos = new THREE.Vector3(player.renderCol + 0.5, 14.5, player.renderRow + 16.5);
  camera.position.copy(camPos);
  camera.lookAt(camTarget);

  const rotateWorldStep = (deltaHeadingDeg: number) => {
    paperMarioSpin = false;
    btnOrient.textContent = 'Orient: Manual';
    btnOrient.classList.add('active');
    manualYawDeg = (manualYawDeg - deltaHeadingDeg + 360) % 360;
    const camHeading = ((360 - manualYawDeg) % 360 + 360) % 360;
    showToast(`World rotated — ${Math.round(camHeading)}° heading`, 1400);
  };

  btnRotL.addEventListener('click', () => rotateWorldStep(-90));
  btnRotR.addEventListener('click', () => rotateWorldStep(90));

  btnOrient.addEventListener('click', () => {
    paperMarioSpin = !paperMarioSpin;
    if (paperMarioSpin) {
      btnOrient.textContent = 'Orient: Paper Mario';
      btnOrient.classList.add('active');
      if (!gyroEnabled) void enableGyro();
      showToast('Paper Mario world spin active — world rotates with orientation/Q & R', 2500);
    } else {
      manualYawDeg = 0;
      btnOrient.textContent = 'Orient: Fixed';
      btnOrient.classList.remove('active');
      showToast('World orientation locked North-up', 1600);
    }
  });

  btnView.addEventListener('click', () => {
    topDownMode = !topDownMode;
    btnView.textContent = topDownMode ? 'View: Overview' : 'View: 2.5D';
    btnView.classList.toggle('active', topDownMode);
    if (scene.fog instanceof THREE.Fog) {
      scene.fog.near = topDownMode ? 75 : 38;
      scene.fog.far = topDownMode ? 170 : 95;
    }
  });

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
        coordsLine.dataset.mp = `Online (${count})`;
      } else {
        mpStatusBadge.textContent = 'Offline';
        mpStatusBadge.classList.add('offline');
        mpStatusBadge.classList.remove('online');
        delete coordsLine.dataset.mp;
      }
    },
    onAuthOk: (record) => {
      gameHud.handleAuthOkSave(record.saveVersion, record.state);
      gameHud.syncGymCooldowns(record.cooldowns ?? {});
      gameHud.flushPendingGymResults();
    },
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
    onRemotePlayersChanged: (players) => {
      built.syncRemotePlayers(players, baker);
      updateTileStatus();
    },
    onPvpInvite: (fromName, roomCode) => {
      gameHud.showDialogue(`${fromName} challenged you to a Link Cable PVP Battle!`, [
        {
          label: 'Accept Duel!',
          primary: true,
          onClick: () => {
            gameHud.closeModal();
            gameHud.joinPvpRoom(roomCode);
          },
        },
        { label: 'Decline', onClick: () => gameHud.closeModal() },
      ]);
    },
    onRuleError: (msg) => showToast(msg, 2400),
    onConfig: (config, serverNow) => {
      gameHud.setEventConfig(config);
      gameHud.setServerClockOffset(serverNow);
    },
    onGymTicket: (ticket) => gameHud.handleGymTicket(ticket),
    onGymDenied: (reason) => gameHud.handleGymDenied(reason),
    onBadgeGranted: (msg) => gameHud.handleBadgeGranted(msg),
    onGymLossRecorded: (msg) => gameHud.handleGymLossRecorded(msg),
    onGymError: (code, message) => gameHud.handleGymError(code, message),
  });
  gameHud.setSaveSyncSender((version, state) => {
    mpClient.sendStateSync(state, version);
  });
  gameHud.setGymSenders(
    (code) => mpClient.sendGymEnter(code),
    (ticketId, won) => mpClient.sendGymResult(ticketId, won),
    () => mpClient.isConnected()
  );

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
          if (pendingIntroOrOnboard) {
            const next = pendingIntroOrOnboard;
            pendingIntroOrOnboard = null;
            next();
          }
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

    if (admin.enabled && (e.ctrlKey || e.metaKey) && e.code === 'KeyZ') {
      e.preventDefault();
      admin.undo();
      return;
    }

    if (isBlockingOverlayOpen()) return;

    if (e.code === 'KeyQ') {
      e.preventDefault();
      rotateWorldStep(-90);
      return;
    }
    if (e.code === 'KeyR') {
      e.preventDefault();
      rotateWorldStep(90);
      return;
    }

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

  // Ground raycasting: Admin edit when enabled, click-to-walk otherwise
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

  renderer.domElement.addEventListener('pointerdown', (e) => {
    if (!admin.enabled || e.button !== 0) return;
    const tile = pickTileFromPointer(e.clientX, e.clientY);
    if (tile) admin.onPointerDown(tile[0], tile[1]);
  });

  renderer.domElement.addEventListener('pointermove', (e) => {
    if (!admin.enabled) return;
    const tile = pickTileFromPointer(e.clientX, e.clientY);
    admin.onPointerMove(tile ? tile[0] : -1, tile ? tile[1] : -1);
  });

  window.addEventListener('pointerup', () => {
    if (admin.enabled) admin.onPointerUp();
  });

  renderer.domElement.addEventListener('pointerleave', () => {
    if (admin.enabled) admin.updateHover(null, null);
  });

  renderer.domElement.addEventListener('click', (e) => {
    if (admin.enabled || isBlockingOverlayOpen()) return;
    const tile = pickTileFromPointer(e.clientX, e.clientY);
    if (!tile) return;
    const path = findWalkablePath(player.row, player.col, tile[0], tile[1], world);
    if (path.length > 0) {
      autoPath = path;
    }
  });

  // Quick warp buttons
  btnCenter.addEventListener('click', () => {
    autoPath = [];
    queuedDir = null;
    player.snapTo(world.playerStart[0], world.playerStart[1], world);
    camSnapNeeded = true;
    updateTileStatus();
    showToast(`Teleported to spawn (${world.playerStart[0]}, ${world.playerStart[1]})`);
  });

  const pokecenter = world.buildings.find((b) => b.kind === 'pokecenter');
  btnPokecenter.addEventListener('click', () => {
    if (!pokecenter) return;
    autoPath = [];
    queuedDir = null;
    const [wr, wc] = findNearestWalkable(pokecenter.doorRow + 1, pokecenter.doorCol, world);
    player.snapTo(wr, wc, world);
    player.facing = 'up';
    camSnapNeeded = true;
    updateTileStatus();
    showToast(`Arrived at ${pokecenter.name} (${wr}, ${wc})`);
  });

  // Google Maps-style Gyro / Compass & 4-Way Movement Heading
  let gyroEnabled = false;
  let hasHardwareCompass = false;
  let smoothCompassDeg: number | null = null;
  let orientationListener: ((ev: DeviceOrientationEvent) => void) | null = null;

  const extractCompassHeading = (ev: DeviceOrientationEvent): number | null => {
    const anyEv = ev as DeviceOrientationEvent & { webkitCompassHeading?: number };
    if (typeof anyEv.webkitCompassHeading === 'number' && Number.isFinite(anyEv.webkitCompassHeading)) {
      return anyEv.webkitCompassHeading;
    }
    if (typeof ev.alpha === 'number' && Number.isFinite(ev.alpha)) {
      const screenAngle = window.screen?.orientation?.angle ?? 0;
      return (((360 - ev.alpha) + screenAngle) % 360 + 360) % 360;
    }
    return null;
  };

  const applyHeadingToPlayer = (rawCompassDeg: number) => {
    if (smoothCompassDeg === null) {
      smoothCompassDeg = rawCompassDeg;
    } else {
      const delta = ((rawCompassDeg - smoothCompassDeg + 540) % 360) - 180;
      smoothCompassDeg = (smoothCompassDeg + delta * 0.28 + 360) % 360;
    }
    const { dir, mapAngleDeg } = compassDegToMapDirection(smoothCompassDeg, world.gps.rotationDeg, player.facing);
    liveWorldHeadingDeg = mapAngleDeg;
    player.setFacing(dir);
    player.setCompassCone(mapAngleDeg);
    btnGyro.textContent = `Gyro ${Math.round(mapAngleDeg)}° ${DIR_SHORT[dir]}`;
  };

  const disableGyro = () => {
    gyroEnabled = false;
    hasHardwareCompass = false;
    smoothCompassDeg = null;
    if (orientationListener) {
      window.removeEventListener('deviceorientationabsolute', orientationListener as EventListener);
      window.removeEventListener('deviceorientation', orientationListener as EventListener);
      orientationListener = null;
    }
    player.setCompassCone(null);
    btnGyro.textContent = 'Gyro: Off';
    btnGyro.classList.remove('active');
  };

  const enableGyro = async () => {
    const DevOrient = DeviceOrientationEvent as unknown as {
      requestPermission?: () => Promise<'granted' | 'denied'>;
    };
    if (typeof DevOrient?.requestPermission === 'function') {
      try {
        const perm = await DevOrient.requestPermission();
        if (perm !== 'granted') {
          showToast('Gyro permission denied');
          return;
        }
      } catch (err) {
        showToast(`Gyro permission error: ${String(err)}`);
        return;
      }
    }

    gyroEnabled = true;
    hasHardwareCompass = false;
    liveWorldHeadingDeg = DIR_ANGLE[player.facing];
    btnGyro.classList.add('active');
    player.setCompassCone(DIR_ANGLE[player.facing]);
    btnGyro.textContent = `Gyro ${DIR_ANGLE[player.facing]}° ${DIR_SHORT[player.facing]}`;

    let gotAbsolute = false;
    orientationListener = (ev: DeviceOrientationEvent) => {
      if (!gyroEnabled) return;
      if (ev.type === 'deviceorientationabsolute') gotAbsolute = true;
      else if (gotAbsolute) return;
      const heading = extractCompassHeading(ev);
      if (heading === null) return;
      hasHardwareCompass = true;
      applyHeadingToPlayer(heading);
    };

    const win = window as Window;
    win.addEventListener('deviceorientationabsolute', orientationListener as EventListener, true);
    win.addEventListener('deviceorientation', orientationListener as EventListener, true);
    showToast('Gyro compass active — sprite snaps to 4 directions', 2400);
  };

  btnGyro.addEventListener('click', () => {
    if (gyroEnabled) disableGyro();
    else void enableGyro();
  });

  // Live Browser GPS watch toggle
  let gpsWatchId: number | null = null;
  const applyGpsPosition = (pos: GeolocationPosition) => {
    if (pos.coords.accuracy > 50) {
      btnGps.textContent = `GPS ±${Math.round(pos.coords.accuracy)}m`;
      return;
    }
    const prevR = player.row;
    const prevC = player.col;
    const { row, col } = latLonToGrid(pos.coords.latitude, pos.coords.longitude, world.gps);
    const outOfBounds = row < 0 || row >= world.height || col < 0 || col >= world.width;
    const [wr, wc] = findNearestWalkable(row, col, world);
    const dist = Math.hypot(wr - prevR, wc - prevC);

    // Point player toward GPS movement vector (or course heading) rasterized to 4 directions
    if (typeof pos.coords.heading === 'number' && Number.isFinite(pos.coords.heading) && (pos.coords.speed ?? 0) > 0.4) {
      const { dir, mapAngleDeg } = compassDegToMapDirection(pos.coords.heading, world.gps.rotationDeg, player.facing);
      player.setFacing(dir);
      if (!hasHardwareCompass) {
        liveWorldHeadingDeg = mapAngleDeg;
        player.setCompassCone(mapAngleDeg);
      }
    } else if (dist >= 0.6) {
      const mv = movementDeltaToDirection(wr - prevR, wc - prevC);
      if (mv) {
        player.setFacing(mv.dir);
        if (!hasHardwareCompass) {
          liveWorldHeadingDeg = mv.mapAngleDeg;
          if (gyroEnabled) player.setCompassCone(mv.mapAngleDeg);
        }
      }
    }

    if (dist >= 15) {
      player.snapTo(wr, wc, world);
      camSnapNeeded = true;
    } else if (dist >= 1) {
      autoPath = findWalkablePath(prevR, prevC, wr, wc, world);
    }
    btnGps.textContent = `GPS ±${Math.round(pos.coords.accuracy)}m`;
    if (dist > 0) {
      gameHud.handleGpsMoveEncounter(
        wr,
        wc,
        dist * world.gps.metersPerTile,
        isOnOrAdjacentToGrass(wr, wc, world),
        Date.now()
      );
    }
    updateTileStatus();
    if (outOfBounds) {
      showToast('GPS locked — clamped to test map edge', 3000);
    }
  };

  btnGps.addEventListener('click', () => {
    if (gpsWatchId !== null) {
      navigator.geolocation.clearWatch(gpsWatchId);
      gpsWatchId = null;
      btnGps.textContent = 'GPS: Off';
      btnGps.classList.remove('active');
      showToast('Live GPS tracking paused — keyboard/tap controls active');
      return;
    }
    if (!window.isSecureContext) {
      showToast('Mobile GPS requires HTTPS! Open https://10.134.222.247:4173/', 4000);
      return;
    }
    if (!('geolocation' in navigator)) {
      showToast('Browser Geolocation API unavailable here');
      return;
    }
    btnGps.textContent = 'GPS: Wait...';
    btnGps.classList.add('active');
    const onGpsErr = (err: GeolocationPositionError) => {
      btnGps.textContent = 'GPS: Blocked';
      btnGps.classList.remove('active');
      if (gpsWatchId !== null) navigator.geolocation.clearWatch(gpsWatchId);
      gpsWatchId = null;
      showToast(`GPS error (${err.code}): ${err.message}`, 4000);
    };
    // Trigger immediate prompt directly inside tap handler, then continue watching
    navigator.geolocation.getCurrentPosition(applyGpsPosition, onGpsErr, {
      enableHighAccuracy: true,
      maximumAge: 3000,
      timeout: 12000,
    });
    gpsWatchId = navigator.geolocation.watchPosition(applyGpsPosition, onGpsErr, {
      enableHighAccuracy: true,
      maximumAge: 3000,
      timeout: 15000,
    });
  });

  const updateTileStatus = () => {
    const sem = world.grid[player.row * world.width + player.col];
    const zoneLabel = SEM_LABELS[sem] ?? 'Zone';
    zonePill.textContent = zoneLabel;
    coordsLine.textContent = `Grid (${player.row}, ${player.col}) · Facing ${player.facing.toUpperCase()}`;
    gameHud.updateZoneBanner(zoneLabel, player.row, player.col, player.facing);
    gameHud.setOverworldMusic(sem);
    updateZeroBallsBanner();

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
        .find((rp) => Math.abs(rp.row - player.row) + Math.abs(rp.col - player.col) === 1) ?? null;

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
      const rawScreenDir = heldDirs.length > 0 ? heldDirs[heldDirs.length - 1] : null;
      const nextDir = rawScreenDir
        ? screenDirToGridDir(rawScreenDir, currentCamYawRad)
        : (queuedDir ? screenDirToGridDir(queuedDir, currentCamYawRad) : autoPath.shift());
      queuedDir = null;
      if (nextDir) {
        player.tryStep(nextDir, world);
        if (!hasHardwareCompass) {
          liveWorldHeadingDeg = DIR_ANGLE[nextDir];
          if (gyroEnabled) {
            player.setCompassCone(DIR_ANGLE[nextDir]);
            btnGyro.textContent = `Gyro ${DIR_ANGLE[nextDir]}° ${DIR_SHORT[nextDir]}`;
          }
        }
      }
    }

    const { finishedStep } = player.update(dt);
    if (finishedStep) {
      gameHud.recordStep();
      mpClient.sendMove(player.row, player.col, player.facing);
      updateTileStatus();
      if (gpsWatchId === null) {
        const sem = world.grid[player.row * world.width + player.col];
        gameHud.handleManualStepEncounter(player.row, player.col, sem, Date.now());
      }
    }
    gameHud.tickEncounters(Date.now());

    // Smooth Paper Mario orbital yaw interpolation + billboard tracking
    const desiredYawDeg = paperMarioSpin ? -liveWorldHeadingDeg : manualYawDeg;
    const desiredYawRad = (desiredYawDeg * Math.PI) / 180;
    const yawDiff = Math.atan2(Math.sin(desiredYawRad - currentCamYawRad), Math.cos(desiredYawRad - currentCamYawRad));
    if (camSnapNeeded) {
      currentCamYawRad = desiredYawRad;
    } else {
      currentCamYawRad += yawDiff * (1 - Math.exp(-7 * dt));
    }
    built.setBillboardYaw(currentCamYawRad);
    player.setCameraYaw(currentCamYawRad);
    if (zeroBallsBanner.classList.contains('visible')) {
      updateZeroBallsBanner();
    }

    const px = player.renderCol + 0.5;
    const pz = player.renderRow + 0.5;
    const distXZ = (topDownMode ? 14 : 15.8) * camZoom;
    const distY = (topDownMode ? 42 : 14.5) * camZoom;
    const lookAhead = topDownMode ? 0 : 1.0;

    const sinY = Math.sin(currentCamYawRad);
    const cosY = Math.cos(currentCamYawRad);
    const desiredTarget = new THREE.Vector3(px - sinY * lookAhead, topDownMode ? 0 : 0.7, pz - cosY * lookAhead);
    const desiredPos = new THREE.Vector3(px + sinY * distXZ, distY, pz + cosY * distXZ);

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

    if (!joinOverlayEl && !activeIntro && !activeOnboarding) {
      renderer.render(scene, camera);
    }
  };

  requestAnimationFrame(animate);
}

bootstrap().catch((err) => {
  console.error(err);
  const app = document.getElementById('app');
  if (app) {
    app.innerHTML = `<pre style="padding:20px;color:#fca5a5;">${String(err)}</pre>`;
  }
});
