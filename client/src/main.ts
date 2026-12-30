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
import { loadAllAssetTextures } from './textures';
import { loadTrainerProfile, type TrainerProfile } from './trainerProfile';
import {
  SEM_OPEN_GROUND,
  SEM_ROAD_MAIN,
  SEM_ROAD_PATH,
  SEM_ROAD_RESIDENTIAL,
  SEM_TALL_GRASS,
  type BuildingSpec,
  type Direction,
  type SignSpec,
  type WorldData,
} from './types';
import { buildWorldScene } from './worldBuilder';

const SEM_LABELS: Record<number, string> = {
  [SEM_OPEN_GROUND]: 'Open Grass',
  [SEM_TALL_GRASS]: 'Tall Grass Park',
  [SEM_ROAD_RESIDENTIAL]: 'Residential Street',
  [SEM_ROAD_MAIN]: 'Arterial Road',
  [SEM_ROAD_PATH]: 'Footpath',
};

function findWalkablePath(
  startR: number,
  startC: number,
  goalR: number,
  goalC: number,
  world: WorldData,
  maxNodes = 4000
): Direction[] {
  if (goalR < 0 || goalR >= world.height || goalC < 0 || goalC >= world.width) return [];
  if (world.collision[goalR * world.width + goalC] !== 0) return [];
  if (startR === goalR && startC === goalC) return [];

  const total = world.width * world.height;
  const parent = new Int32Array(total).fill(-1);
  const moveDir = new Int8Array(total).fill(-1);
  const startIdx = startR * world.width + startC;
  const goalIdx = goalR * world.width + goalC;
  parent[startIdx] = startIdx;

  const queue: number[] = [startIdx];
  const dirs: Array<[number, number, number]> = [
    [1, 0, 0], // down
    [-1, 0, 1], // up
    [0, -1, 2], // left
    [0, 1, 3], // right
  ];
  const names: Direction[] = ['down', 'up', 'left', 'right'];

  let head = 0;
  let found = false;
  while (head < queue.length && head < maxNodes) {
    const cur = queue[head++];
    if (cur === goalIdx) {
      found = true;
      break;
    }
    const r = Math.floor(cur / world.width);
    const c = cur % world.width;
    for (const [dr, dc, dId] of dirs) {
      const nr = r + dr;
      const nc = c + dc;
      if (nr < 0 || nr >= world.height || nc < 0 || nc >= world.width) continue;
      const nIdx = nr * world.width + nc;
      if (parent[nIdx] !== -1 || world.collision[nIdx] !== 0) continue;
      parent[nIdx] = cur;
      moveDir[nIdx] = dId;
      queue.push(nIdx);
    }
  }

  if (!found) return [];
  const path: Direction[] = [];
  let trace = goalIdx;
  while (trace !== startIdx) {
    path.push(names[moveDir[trace]]);
    trace = parent[trace];
  }
  path.reverse();
  return path;
}

function findNearestWalkable(targetR: number, targetC: number, world: WorldData): [number, number] {
  const cr = Math.max(0, Math.min(world.height - 1, Math.round(targetR)));
  const cc = Math.max(0, Math.min(world.width - 1, Math.round(targetC)));
  if (world.collision[cr * world.width + cc] === 0) return [cr, cc];
  for (let rad = 1; rad <= 12; rad++) {
    for (let dr = -rad; dr <= rad; dr++) {
      for (let dc = -rad; dc <= rad; dc++) {
        const nr = cr + dr;
        const nc = cc + dc;
        if (nr >= 0 && nr < world.height && nc >= 0 && nc < world.width) {
          if (world.collision[nr * world.width + nc] === 0) return [nr, nc];
        }
      }
    }
  }
  return world.playerStart;
}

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

  // Quick lookup maps for interactive doors & signs (rebuilt after admin edits)
  const doorAt = new Map<string, BuildingSpec>();
  const signAt = new Map<string, SignSpec>();
  const rebuildInteractiveIndexes = () => {
    doorAt.clear();
    for (const b of world.buildings) {
      doorAt.set(`${b.doorRow + 1},${b.doorCol}`, b);
    }
    signAt.clear();
    for (const s of world.signs) {
      signAt.set(`${s.row},${s.col}`, s);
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
  encounterBanner.textContent = 'Tall Grass · Tap to Encounter!';
  app.appendChild(encounterBanner);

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

  let activeProfile: TrainerProfile = loadTrainerProfile();
  const baker = new SpriteBaker(rawImages.playerSheet);
  let bakedAssets = baker.bakeCharacterAssets(activeProfile);
  player.setCustomSheetCanvas(bakedAssets.bakedWalkCanvas);

  let activeOnboarding: OnboardingScreen | null = null;
  const openOnboarding = (mode: OnboardingMode) => {
    if (activeOnboarding) return;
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

  const gameHud = new GameHud(app, engine, {
    onToast: showToast,
    onBattleStateChanged: (inBattle) => {
      dpad.style.display = inBattle ? 'none' : 'grid';
      if (inBattle) actionBtn.classList.remove('visible');
    },
    onOpenCustomizer: () => openOnboarding('customize'),
  });
  gameHud.setTrainerProfile(activeProfile, bakedAssets, activeProfile.hasCompletedOnboarding);
  baker.preloadAll(() => {
    if (!activeOnboarding) {
      bakedAssets = baker.bakeCharacterAssets(activeProfile);
      gameHud.setTrainerProfile(activeProfile, bakedAssets, false);
    }
  });

  const forceOnboard = window.location.search.includes('onboard=1');
  const shouldOnboard = !activeProfile.hasCompletedOnboarding || forceOnboard;

  if (!window.location.hash.includes('admin') && !window.location.search.includes('nointro')) {
    new IntroScreen(app, engine, () => {
      if (shouldOnboard) {
        openOnboarding('onboarding');
      } else {
        showToast(`Welcome back, ${activeProfile.name}!`, 1800);
      }
    });
  } else if (!window.location.hash.includes('admin') && shouldOnboard) {
    openOnboarding('onboarding');
  }

  const refreshActionBtnVisibility = () => {
    if (gameHud.isOverlayOpen()) {
      actionBtn.classList.remove('visible');
      return;
    }
    if (activeDoor || activeSign) actionBtn.classList.add('visible');
  };

  btnToolsToggle.addEventListener('click', () => {
    const collapsed = toolsDrawer.classList.toggle('collapsed');
    btnToolsToggle.textContent = collapsed ? '⚙ Tools ▾' : '⚙ Tools ▴';
  });

  btnBattleTest.addEventListener('click', () => gameHud.startWildEncounter());
  encounterBanner.addEventListener('click', () => gameHud.startWildEncounter());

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

  const screenDirToGridDir = (screenDir: Direction, yawRad: number): Direction => {
    const camHeadingDeg = ((-yawRad * 180) / Math.PI) % 360;
    const screenOffset: Record<Direction, number> = { up: 0, right: 90, down: 180, left: 270 };
    const worldDeg = (((camHeadingDeg + screenOffset[screenDir]) % 360) + 360) % 360;
    const quad = Math.round(worldDeg / 90) % 4;
    return (['up', 'right', 'down', 'left'] as const)[quad];
  };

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
  let tallGrassSteps = 0;

  const triggerInteract = () => {
    if (activeDoor) {
      actionBtn.classList.remove('visible');
      gameHud.interactDoor(activeDoor);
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
    if (admin.enabled) return;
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
  const DIR_ANGLE: Record<Direction, number> = { up: 0, right: 90, down: 180, left: 270 };
  const DIR_SHORT: Record<Direction, string> = { up: 'N', right: 'E', down: 'S', left: 'W' };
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

    const inGrass = sem === SEM_TALL_GRASS;
    encounterBanner.classList.toggle('visible', inGrass);

    activeDoor = doorAt.get(`${player.row},${player.col}`) ?? null;
    if (activeDoor) {
      doorHighlightMesh.position.set(activeDoor.doorCol + 0.5, 0.035, activeDoor.doorRow + 1.5);
      doorHighlightMesh.visible = true;
    } else {
      doorHighlightMesh.visible = false;
    }

    // Check facing/adjacent wooden signpost
    const adjChecks: Array<[number, number]> = [
      [player.row - 1, player.col],
      [player.row + 1, player.col],
      [player.row, player.col - 1],
      [player.row, player.col + 1],
    ];
    activeSign = null;
    for (const [sr, sc] of adjChecks) {
      const hit = signAt.get(`${sr},${sc}`);
      if (hit) {
        activeSign = hit;
        break;
      }
    }

    if (activeDoor) {
      const label = activeDoor.name.length > 26 ? `${activeDoor.name.slice(0, 25)}…` : activeDoor.name;
      actionBtn.textContent = `[E] ${label}`;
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

    if (!player.isMoving() && !gameHud.isOverlayOpen()) {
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
      updateTileStatus();
      const sem = world.grid[player.row * world.width + player.col];
      if (sem === SEM_TALL_GRASS) {
        tallGrassSteps += 1;
        if (tallGrassSteps % 5 === 0) {
          gameHud.startWildEncounter();
        }
      }
    }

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

    renderer.render(scene, camera);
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
