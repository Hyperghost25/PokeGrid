import * as THREE from 'three';
import {
  SEM_BUILDING,
  SEM_OPEN_GROUND,
  SEM_ROAD_MAIN,
  SEM_ROAD_PATH,
  SEM_ROAD_RESIDENTIAL,
  SEM_TALL_GRASS,
  SEM_TREE,
  SEM_WATER,
  type BuildingSpec,
  type WorldData,
} from './types';
import type { BuiltWorld } from './worldBuilder';

export type AdminToolId =
  | 'select'
  | 'grass'
  | 'road_res'
  | 'road_main'
  | 'road_path'
  | 'tall_grass'
  | 'water'
  | 'tree'
  | 'fence'
  | 'sign'
  | 'bldg_red'
  | 'bldg_blue'
  | 'bldg_grey'
  | 'bldg_pokecenter'
  | 'bldg_pokemart'
  | 'bldg_gym'
  | 'erase';

const BUILDING_PRESETS: Record<string, { kind: string; width: number; height: number; defaultName: string }> = {
  bldg_red: { kind: 'house_red_4x4', width: 4, height: 4, defaultName: 'Red Roof House' },
  bldg_blue: { kind: 'house_blue_4x4', width: 4, height: 4, defaultName: 'Blue Roof House' },
  bldg_grey: { kind: 'house_grey_4x4', width: 4, height: 4, defaultName: 'Slate Lab House' },
  bldg_pokecenter: { kind: 'pokecenter', width: 5, height: 5, defaultName: 'PokéCenter Rest Hall' },
  bldg_pokemart: { kind: 'pokemart', width: 4, height: 4, defaultName: 'Supply PokéMart' },
  bldg_gym: { kind: 'gym_5x4', width: 5, height: 4, defaultName: 'Campus Gym' },
};

const STORAGE_KEY = 'tilewalk_admin_world_v1';

interface WorldSnapshot {
  grid: number[];
  collision: number[];
  buildings: BuildingSpec[];
  trees: Array<{ row: number; col: number }>;
  fences: Array<{ row: number; col: number }>;
  signs: Array<{ row: number; col: number; label: string }>;
}

export interface AdminCallbacks {
  onWorldChanged: () => void;
  showToast: (msg: string, ms?: number) => void;
  onResetRequested: () => Promise<void>;
  getAuthToken?: () => string;
}

export class AdminEditor {
  public enabled = false;
  public activeTool: AdminToolId = 'select';
  public brushSize: 1 | 3 = 1;
  public floodFillMode = false;

  private readonly drawer: HTMLElement;
  private readonly inspectorCard: HTMLElement;
  private readonly statsLine: HTMLElement;
  private readonly hoverMesh: THREE.Mesh;
  private readonly hoverMat: THREE.MeshBasicMaterial;
  private readonly doorPreviewMesh: THREE.Mesh;
  private readonly overlayMesh: THREE.Mesh;
  private readonly overlayMat: THREE.MeshBasicMaterial;
  private overlayEnabled = false;
  private overlayXray = true;
  private overlayOpacity = 0.55;
  private overlayLoaded = false;

  private undoStack: WorldSnapshot[] = [];
  private selectedBuildingId: number | null = null;
  private isDragging = false;
  private lastDragKey = '';

  constructor(
    private readonly world: WorldData,
    private readonly built: BuiltWorld,
    scene: THREE.Scene,
    private readonly callbacks: AdminCallbacks
  ) {
    // Ground cursor preview overlay
    const hoverGeom = new THREE.PlaneGeometry(1, 1);
    hoverGeom.rotateX(-Math.PI / 2);
    this.hoverMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.45,
      depthWrite: false,
      depthTest: false,
    });
    this.hoverMesh = new THREE.Mesh(hoverGeom, this.hoverMat);
    this.hoverMesh.position.y = 0.05;
    this.hoverMesh.renderOrder = 65;
    this.hoverMesh.visible = false;
    scene.add(this.hoverMesh);

    const doorGeom = new THREE.PlaneGeometry(0.9, 0.9);
    doorGeom.rotateX(-Math.PI / 2);
    this.doorPreviewMesh = new THREE.Mesh(
      doorGeom,
      new THREE.MeshBasicMaterial({ color: 0xfacc15, transparent: true, opacity: 0.75, depthWrite: false, depthTest: false })
    );
    this.doorPreviewMesh.position.y = 0.06;
    this.doorPreviewMesh.renderOrder = 66;
    this.doorPreviewMesh.visible = false;
    scene.add(this.doorPreviewMesh);

    // Ground-registered Real Satellite Map Overlay (Ground or X-Ray through buildings)
    const overlayGeom = new THREE.PlaneGeometry(world.width, world.height);
    overlayGeom.rotateX(-Math.PI / 2);
    this.overlayMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: this.overlayOpacity,
      depthWrite: false,
      depthTest: false,
    });
    this.overlayMesh = new THREE.Mesh(overlayGeom, this.overlayMat);
    this.overlayMesh.position.set(world.width / 2, 0.045, world.height / 2);
    this.overlayMesh.renderOrder = 60;
    this.overlayMesh.visible = false;
    scene.add(this.overlayMesh);

    // Build right-side Admin drawer
    this.drawer = document.createElement('aside');
    this.drawer.className = 'admin-drawer';
    this.drawer.innerHTML = `
      <div class="admin-header">
        <span>MAP EDITOR (ADMIN)</span>
        <button id="adm-close" class="btn">Done</button>
      </div>
      <div id="adm-stats" class="admin-stats"></div>

      <div class="admin-section">
        <div class="admin-label">Real Map Overlay</div>
        <div class="admin-grid">
          <button id="adm-overlay-toggle" class="btn">Real Map: Off</button>
          <button id="adm-overlay-layer" class="btn">Mode: X-Ray</button>
        </div>
        <div class="admin-slider-row">
          <span>Opacity</span>
          <input id="adm-overlay-opacity" type="range" min="10" max="100" value="55" />
          <span id="adm-overlay-pct">55%</span>
        </div>
      </div>

      <div class="admin-section">
        <div class="admin-label">Tool & Brush</div>
        <div class="admin-grid">
          <button data-tool="select" class="btn active">Select / Edit</button>
          <button data-tool="erase" class="btn">Eraser</button>
          <button id="adm-brush-toggle" class="btn">Brush: 1×1</button>
          <button id="adm-fill-toggle" class="btn">Fill: Bucket</button>
        </div>
      </div>

      <div class="admin-section">
        <div class="admin-label">Terrain</div>
        <div class="admin-grid">
          <button data-tool="grass" class="btn">Open Grass</button>
          <button data-tool="tall_grass" class="btn">Tall Grass</button>
          <button data-tool="road_res" class="btn">Street</button>
          <button data-tool="road_main" class="btn">Main Road</button>
          <button data-tool="road_path" class="btn">Footpath</button>
          <button data-tool="water" class="btn">Water</button>
        </div>
      </div>

      <div class="admin-section">
        <div class="admin-label">Props & Landmarks</div>
        <div class="admin-grid">
          <button data-tool="tree" class="btn">2×2 Pine Tree</button>
          <button data-tool="fence" class="btn">White Fence</button>
          <button data-tool="sign" class="btn">Signpost</button>
          <button data-tool="bldg_gym" class="btn">Gym (5×4)</button>
          <button data-tool="bldg_pokecenter" class="btn">PokéCenter</button>
          <button data-tool="bldg_pokemart" class="btn">PokéMart</button>
          <button data-tool="bldg_red" class="btn">Red House</button>
          <button data-tool="bldg_blue" class="btn">Blue House</button>
          <button data-tool="bldg_grey" class="btn">Slate House</button>
        </div>
      </div>

      <div id="adm-inspector" class="admin-inspector" style="display:none;"></div>

      <div class="admin-section admin-actions">
        <button id="adm-undo" class="btn">Undo (Ctrl+Z)</button>
        <button id="adm-save-server" class="btn active">Save to Server</button>
        <button id="adm-download" class="btn">Export JSON</button>
        <button id="adm-reset" class="btn danger">Reset Default</button>
      </div>
    `;
    document.body.appendChild(this.drawer);

    this.inspectorCard = this.drawer.querySelector('#adm-inspector')!;
    this.statsLine = this.drawer.querySelector('#adm-stats')!;
    this.updateStats();

    this.drawer.querySelector('#adm-close')!.addEventListener('click', () => this.setEnabled(false));
    this.drawer.querySelectorAll<HTMLButtonElement>('button[data-tool]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.activeTool = btn.dataset.tool as AdminToolId;
        this.drawer.querySelectorAll('button[data-tool]').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        if (this.activeTool !== 'select') {
          this.selectedBuildingId = null;
          this.inspectorCard.style.display = 'none';
        }
      });
    });

    const brushBtn = this.drawer.querySelector('#adm-brush-toggle') as HTMLButtonElement;
    brushBtn.addEventListener('click', () => {
      this.brushSize = this.brushSize === 1 ? 3 : 1;
      brushBtn.textContent = `Brush: ${this.brushSize}×${this.brushSize}`;
    });

    const fillBtn = this.drawer.querySelector('#adm-fill-toggle') as HTMLButtonElement;
    fillBtn.addEventListener('click', () => {
      this.floodFillMode = !this.floodFillMode;
      fillBtn.classList.toggle('active', this.floodFillMode);
      fillBtn.textContent = this.floodFillMode ? 'Fill: ON' : 'Fill: Bucket';
      if (this.floodFillMode && !this.isTerrainTool()) {
        // Default cleanly to Tall Grass if a non-terrain tool was selected
        this.activeTool = 'tall_grass';
        this.drawer.querySelectorAll('button[data-tool]').forEach((b) => {
          b.classList.toggle('active', (b as HTMLButtonElement).dataset.tool === 'tall_grass');
        });
        this.selectedBuildingId = null;
        this.inspectorCard.style.display = 'none';
      }
      this.callbacks.showToast(
        this.floodFillMode ? 'Bucket Fill ON — click any grass/road patch to flood' : 'Bucket Fill OFF',
        1800
      );
    });

    const overlayToggleBtn = this.drawer.querySelector('#adm-overlay-toggle') as HTMLButtonElement;
    const overlayLayerBtn = this.drawer.querySelector('#adm-overlay-layer') as HTMLButtonElement;
    const overlaySlider = this.drawer.querySelector('#adm-overlay-opacity') as HTMLInputElement;
    const overlayPct = this.drawer.querySelector('#adm-overlay-pct') as HTMLElement;

    const syncOverlay = () => {
      this.overlayMesh.visible = this.enabled && this.overlayEnabled && this.overlayLoaded;
      this.overlayMat.opacity = this.overlayOpacity;
      this.overlayMat.depthTest = !this.overlayXray;
      this.overlayMesh.renderOrder = this.overlayXray ? 60 : 4;
      overlayToggleBtn.textContent = this.overlayEnabled ? 'Real Map: On' : 'Real Map: Off';
      overlayToggleBtn.classList.toggle('active', this.overlayEnabled);
      overlayLayerBtn.textContent = this.overlayXray ? 'Mode: X-Ray' : 'Mode: Ground';
      overlayLayerBtn.classList.toggle('active', this.overlayXray);
      overlayPct.textContent = `${Math.round(this.overlayOpacity * 100)}%`;
    };

    const ensureOverlayTexture = () => {
      if (this.overlayLoaded) return;
      const url = this.world.realMapOverlay ?? '/assets/real_satellite_overlay.png';
      new THREE.TextureLoader().load(
        url,
        (tex) => {
          tex.colorSpace = THREE.SRGBColorSpace;
          tex.minFilter = THREE.LinearFilter;
          tex.magFilter = THREE.LinearFilter;
          this.overlayMat.map = tex;
          this.overlayMat.needsUpdate = true;
          this.overlayLoaded = true;
          syncOverlay();
        },
        undefined,
        () => {
          this.callbacks.showToast('Real satellite overlay image not found');
          this.overlayEnabled = false;
          syncOverlay();
        }
      );
    };

    overlayToggleBtn.addEventListener('click', () => {
      this.overlayEnabled = !this.overlayEnabled;
      if (this.overlayEnabled) ensureOverlayTexture();
      syncOverlay();
    });

    overlayLayerBtn.addEventListener('click', () => {
      this.overlayXray = !this.overlayXray;
      syncOverlay();
    });

    overlaySlider.addEventListener('input', () => {
      this.overlayOpacity = Math.max(0.1, Math.min(1.0, Number(overlaySlider.value) / 100));
      if (!this.overlayEnabled) {
        this.overlayEnabled = true;
        ensureOverlayTexture();
      }
      syncOverlay();
    });

    this.drawer.querySelector('#adm-undo')!.addEventListener('click', () => this.undo());
    this.drawer.querySelector('#adm-save-server')!.addEventListener('click', () => void this.saveToServer());
    this.drawer.querySelector('#adm-download')!.addEventListener('click', () => this.downloadJson());
    this.drawer.querySelector('#adm-reset')!.addEventListener('click', () => void this.resetDefault());
  }

  public static loadCachedDraft(): WorldSnapshot | null {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.grid) && Array.isArray(parsed.buildings)) {
        return parsed as WorldSnapshot;
      }
    } catch {
      // ignore corrupt cache
    }
    return null;
  }

  public applySnapshot(snap: WorldSnapshot): void {
    this.world.grid = [...snap.grid];
    this.world.collision = [...snap.collision];
    this.world.buildings = snap.buildings.map((b) => ({ ...b }));
    this.world.trees = snap.trees.map((t) => ({ ...t }));
    this.world.fences = snap.fences.map((f) => ({ ...f }));
    this.world.signs = snap.signs.map((s) => ({ ...s }));
    this.built.repaintGround(0, 0, this.world.height - 1, this.world.width - 1);
    this.built.rebuildStructures();
    this.updateStats();
    this.callbacks.onWorldChanged();
  }

  public setEnabled(on: boolean): void {
    this.enabled = on;
    this.drawer.classList.toggle('open', on);
    this.overlayMesh.visible = on && this.overlayEnabled && this.overlayLoaded;
    if (!on) {
      this.hoverMesh.visible = false;
      this.doorPreviewMesh.visible = false;
      this.isDragging = false;
    }
  }

  private pushUndoSnapshot(): void {
    const snap: WorldSnapshot = {
      grid: [...this.world.grid],
      collision: [...this.world.collision],
      buildings: this.world.buildings.map((b) => ({ ...b })),
      trees: this.world.trees.map((t) => ({ ...t })),
      fences: this.world.fences.map((f) => ({ ...f })),
      signs: this.world.signs.map((s) => ({ ...s })),
    };
    this.undoStack.push(snap);
    if (this.undoStack.length > 25) this.undoStack.shift();
  }

  private persistLocal(): void {
    try {
      const snap: WorldSnapshot = {
        grid: this.world.grid,
        collision: this.world.collision,
        buildings: this.world.buildings,
        trees: this.world.trees,
        fences: this.world.fences,
        signs: this.world.signs,
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(snap));
    } catch {
      // ignore storage quota
    }
  }

  public undo(): void {
    const snap = this.undoStack.pop();
    if (!snap) {
      this.callbacks.showToast('Nothing to undo');
      return;
    }
    this.applySnapshot(snap);
    this.persistLocal();
    this.callbacks.showToast('Reverted last edit');
  }

  private updateStats(): void {
    const gyms = this.world.buildings.filter((b) => b.kind.includes('gym')).length;
    const centers = this.world.buildings.filter((b) => b.kind === 'pokecenter').length;
    const marts = this.world.buildings.filter((b) => b.kind === 'pokemart').length;
    this.statsLine.textContent = `${this.world.buildings.length} Bldgs (Gym:${gyms} PC:${centers} PM:${marts}) · ${this.world.trees.length} Trees · ${this.world.signs.length} Signs`;
  }

  public updateHover(row: number | null, col: number | null): void {
    if (!this.enabled || row === null || col === null || row < 0 || row >= this.world.height || col < 0 || col >= this.world.width) {
      this.hoverMesh.visible = false;
      this.doorPreviewMesh.visible = false;
      return;
    }

    const preset = BUILDING_PRESETS[this.activeTool];
    if (preset) {
      const r0 = row - Math.floor(preset.height / 2);
      const c0 = col - Math.floor(preset.width / 2);
      const valid = this.canPlaceBuilding(r0, c0, preset.height, preset.width);
      this.hoverMesh.scale.set(preset.width, preset.height, 1);
      this.hoverMesh.position.set(c0 + preset.width / 2, 0.06, r0 + preset.height / 2);
      this.hoverMat.color.setHex(valid ? 0x22c55e : 0xef4444);
      this.hoverMesh.visible = true;

      this.doorPreviewMesh.position.set(c0 + Math.floor(preset.width / 2) + 0.5, 0.07, r0 + preset.height + 0.5);
      this.doorPreviewMesh.visible = true;
      return;
    }

    this.doorPreviewMesh.visible = false;
    const sz = this.activeTool === 'tree' ? 2 : this.isTerrainTool() && !this.floodFillMode ? this.brushSize : 1;
    this.hoverMesh.scale.set(sz, sz, 1);
    if (sz === 2) {
      const sr = Math.floor(row / 2) * 2;
      const sc = Math.floor(col / 2) * 2;
      this.hoverMesh.position.set(sc + 1, 0.06, sr + 1);
    } else {
      this.hoverMesh.position.set(col + 0.5, 0.06, row + 0.5);
    }
    this.hoverMat.color.setHex(this.activeTool === 'erase' ? 0xef4444 : 0x38bdf8);
    this.hoverMesh.visible = true;
  }

  private isTerrainTool(): boolean {
    return (
      this.activeTool === 'grass' ||
      this.activeTool === 'road_res' ||
      this.activeTool === 'road_main' ||
      this.activeTool === 'road_path' ||
      this.activeTool === 'tall_grass' ||
      this.activeTool === 'water'
    );
  }

  public onPointerDown(row: number, col: number): void {
    if (!this.enabled) return;
    this.isDragging = true;
    this.lastDragKey = '';
    this.applyAt(row, col, true);
  }

  public onPointerMove(row: number, col: number): void {
    if (!this.enabled) return;
    this.updateHover(row, col);
    if (this.isDragging && !this.floodFillMode && (this.isTerrainTool() || this.activeTool === 'erase')) {
      this.applyAt(row, col, false);
    }
  }

  public onPointerUp(): void {
    this.isDragging = false;
    this.lastDragKey = '';
  }

  private canPlaceBuilding(r0: number, c0: number, h: number, w: number): boolean {
    if (r0 < 0 || c0 < 0 || r0 + h >= this.world.height || c0 + w > this.world.width) return false;
    for (let r = r0; r < r0 + h; r++) {
      for (let c = c0; c < c0 + w; c++) {
        if (this.world.grid[r * this.world.width + c] === SEM_BUILDING) return false;
      }
    }
    return true;
  }

  private applyAt(row: number, col: number, isClick: boolean): void {
    if (row < 0 || row >= this.world.height || col < 0 || col >= this.world.width) return;
    const key = `${row},${col}`;
    if (key === this.lastDragKey && !isClick) return;
    this.lastDragKey = key;

    if (this.activeTool === 'select') {
      const hitBldg = this.world.buildings.find(
        (b) => row >= b.row0 && row < b.row0 + b.height && col >= b.col0 && col < b.col0 + b.width
      );
      if (hitBldg) {
        this.showBuildingInspector(hitBldg);
      } else {
        const hitSignIdx = this.world.signs.findIndex((s) => s.row === row && s.col === col);
        if (hitSignIdx !== -1) {
          this.showSignInspector(hitSignIdx);
        } else {
          this.selectedBuildingId = null;
          this.inspectorCard.style.display = 'none';
          this.callbacks.showToast(`Tile (${row}, ${col}) — click a building or sign to inspect`, 1600);
        }
      }
      return;
    }

    if (this.isTerrainTool()) {
      const semMap: Record<string, { sem: number; solid: number }> = {
        grass: { sem: SEM_OPEN_GROUND, solid: 0 },
        tall_grass: { sem: SEM_TALL_GRASS, solid: 0 },
        road_res: { sem: SEM_ROAD_RESIDENTIAL, solid: 0 },
        road_main: { sem: SEM_ROAD_MAIN, solid: 0 },
        road_path: { sem: SEM_ROAD_PATH, solid: 0 },
        water: { sem: SEM_WATER, solid: 1 },
      };
      const target = semMap[this.activeTool];

      if (this.floodFillMode) {
        if (!isClick) return;
        const { width, height, grid } = this.world;
        const sourceSem = grid[row * width + col];
        if (sourceSem === SEM_BUILDING || sourceSem === SEM_TREE) {
          this.callbacks.showToast('Click grass or road to flood fill (not buildings/trees)');
          return;
        }
        if (sourceSem === target.sem) {
          this.callbacks.showToast('Region already uses this terrain type', 1400);
          return;
        }

        const blockers = new Uint8Array(width * height);
        for (const f of this.world.fences) blockers[f.row * width + f.col] = 1;
        for (const s of this.world.signs) blockers[s.row * width + s.col] = 1;

        const startIdx = row * width + col;
        if (blockers[startIdx]) return;

        const visited = new Uint8Array(width * height);
        const queue = new Int32Array(width * height);
        let head = 0;
        let tail = 0;
        visited[startIdx] = 1;
        queue[tail++] = startIdx;

        let minR = row;
        let maxR = row;
        let minC = col;
        let maxC = col;

        while (head < tail) {
          const cur = queue[head++];
          const cr = Math.floor(cur / width);
          const cc = cur % width;
          if (cr < minR) minR = cr;
          if (cr > maxR) maxR = cr;
          if (cc < minC) minC = cc;
          if (cc > maxC) maxC = cc;

          const neighbors: Array<[number, number]> = [
            [cr - 1, cc],
            [cr + 1, cc],
            [cr, cc - 1],
            [cr, cc + 1],
          ];
          for (const [nr, nc] of neighbors) {
            if (nr < 0 || nr >= height || nc < 0 || nc >= width) continue;
            const nIdx = nr * width + nc;
            if (visited[nIdx] || blockers[nIdx] || grid[nIdx] !== sourceSem) continue;
            visited[nIdx] = 1;
            queue[tail++] = nIdx;
          }
        }

        this.pushUndoSnapshot();
        for (let i = 0; i < tail; i++) {
          const idx = queue[i];
          this.world.grid[idx] = target.sem;
          this.world.collision[idx] = target.solid;
        }
        this.built.repaintGround(minR - 1, minC - 1, maxR + 1, maxC + 1);
        if (sourceSem === SEM_TALL_GRASS || target.sem === SEM_TALL_GRASS) {
          this.built.rebuildStructures();
        }
        this.persistLocal();
        this.callbacks.onWorldChanged();
        this.callbacks.showToast(`Flood-filled ${tail} tiles`, 2000);
        return;
      }

      this.pushUndoSnapshot();
      const half = this.brushSize === 3 ? 1 : 0;
      let structDirty = false;
      const minR = Math.max(0, row - half);
      const maxR = Math.min(this.world.height - 1, row + half);
      const minC = Math.max(0, col - half);
      const maxC = Math.min(this.world.width - 1, col + half);

      for (let r = minR; r <= maxR; r++) {
        for (let c = minC; c <= maxC; c++) {
          const idx = r * this.world.width + c;
          if (this.world.grid[idx] === SEM_BUILDING) continue; // Don't overwrite buildings with ground brush
          if (this.world.grid[idx] === SEM_TALL_GRASS || target.sem === SEM_TALL_GRASS) structDirty = true;
          this.world.grid[idx] = target.sem;
          this.world.collision[idx] = target.solid;
        }
      }
      this.built.repaintGround(minR - 1, minC - 1, maxR + 1, maxC + 1);
      if (structDirty) this.built.rebuildStructures();
      this.persistLocal();
      this.callbacks.onWorldChanged();
      return;
    }

    if (this.activeTool === 'tree') {
      const sr = Math.floor(row / 2) * 2;
      const sc = Math.floor(col / 2) * 2;
      if (sr + 1 >= this.world.height || sc + 1 >= this.world.width) return;
      for (let r = sr; r <= sr + 1; r++) {
        for (let c = sc; c <= sc + 1; c++) {
          if (this.world.grid[r * this.world.width + c] === SEM_BUILDING) {
            this.callbacks.showToast('Clear building before placing trees');
            return;
          }
        }
      }
      this.pushUndoSnapshot();
      const center = { row: sr + 1.0, col: sc + 1.0 };
      if (!this.world.trees.some((t) => Math.abs(t.row - center.row) < 0.5 && Math.abs(t.col - center.col) < 0.5)) {
        this.world.trees.push(center);
      }
      for (let r = sr; r <= sr + 1; r++) {
        for (let c = sc; c <= sc + 1; c++) {
          this.world.grid[r * this.world.width + c] = SEM_TREE;
          this.world.collision[r * this.world.width + c] = 1;
        }
      }
      this.built.repaintGround(sr - 1, sc - 1, sr + 2, sc + 2);
      this.built.rebuildStructures();
      this.updateStats();
      this.persistLocal();
      this.callbacks.onWorldChanged();
      return;
    }

    if (this.activeTool === 'fence' || this.activeTool === 'sign') {
      if (this.world.grid[row * this.world.width + col] === SEM_BUILDING) return;
      this.pushUndoSnapshot();
      if (this.activeTool === 'fence') {
        if (!this.world.fences.some((f) => f.row === row && f.col === col)) {
          this.world.fences.push({ row, col });
        }
      } else {
        const label = window.prompt('Signpost text:', 'Campus Landmark Sign') ?? 'Campus Sign';
        const existing = this.world.signs.find((s) => s.row === row && s.col === col);
        if (existing) existing.label = label;
        else this.world.signs.push({ row, col, label });
      }
      this.world.collision[row * this.world.width + col] = 1;
      this.built.rebuildStructures();
      this.updateStats();
      this.persistLocal();
      this.callbacks.onWorldChanged();
      return;
    }

    const preset = BUILDING_PRESETS[this.activeTool];
    if (preset) {
      const r0 = row - Math.floor(preset.height / 2);
      const c0 = col - Math.floor(preset.width / 2);
      if (!this.canPlaceBuilding(r0, c0, preset.height, preset.width)) {
        this.callbacks.showToast('Cannot overlap existing building or map border');
        return;
      }
      this.pushUndoSnapshot();
      const nextId = this.world.buildings.reduce((m, b) => Math.max(m, b.id), 0) + 1;
      const doorRow = r0 + preset.height - 1;
      const doorCol = c0 + Math.floor(preset.width / 2);
      const newB: BuildingSpec = {
        id: nextId,
        name: `${preset.defaultName} #${nextId}`,
        kind: preset.kind,
        row0: r0,
        col0: c0,
        height: preset.height,
        width: preset.width,
        doorRow,
        doorCol,
        hasMailbox: false,
      };
      this.world.buildings.push(newB);
      for (let r = r0; r < r0 + preset.height; r++) {
        for (let c = c0; c < c0 + preset.width; c++) {
          this.world.grid[r * this.world.width + c] = SEM_BUILDING;
          this.world.collision[r * this.world.width + c] = 1;
        }
      }
      // Ensure doorstep tile is clear & walkable
      const stepIdx = (doorRow + 1) * this.world.width + doorCol;
      if (this.world.grid[stepIdx] === SEM_TREE || this.world.grid[stepIdx] === SEM_WATER) {
        this.world.grid[stepIdx] = SEM_OPEN_GROUND;
      }
      this.world.collision[stepIdx] = 0;

      this.built.repaintGround(r0 - 2, c0 - 2, r0 + preset.height + 1, c0 + preset.width + 1);
      this.built.rebuildStructures();
      this.updateStats();
      this.persistLocal();
      this.callbacks.onWorldChanged();
      this.showBuildingInspector(newB);
      this.callbacks.showToast(`Placed ${newB.name}`);
      return;
    }

    if (this.activeTool === 'erase') {
      this.pushUndoSnapshot();
      const bIdx = this.world.buildings.findIndex(
        (b) => row >= b.row0 && row < b.row0 + b.height && col >= b.col0 && col < b.col0 + b.width
      );
      if (bIdx !== -1) {
        const removed = this.world.buildings.splice(bIdx, 1)[0];
        this.clearBuildingFootprint(removed);
        this.built.repaintGround(removed.row0 - 2, removed.col0 - 2, removed.row0 + removed.height + 1, removed.col0 + removed.width + 1);
        this.built.rebuildStructures();
        this.updateStats();
        this.persistLocal();
        this.callbacks.onWorldChanged();
        this.callbacks.showToast(`Deleted ${removed.name}`);
        return;
      }

      this.world.fences = this.world.fences.filter((f) => !(f.row === row && f.col === col));
      this.world.signs = this.world.signs.filter((s) => !(s.row === row && s.col === col));
      this.world.trees = this.world.trees.filter((t) => !(Math.abs(t.row - (row + 0.5)) <= 1.1 && Math.abs(t.col - (col + 0.5)) <= 1.1));

      if (this.world.grid[row * this.world.width + col] === SEM_TREE) {
        const sr = Math.floor(row / 2) * 2;
        const sc = Math.floor(col / 2) * 2;
        for (let r = sr; r <= sr + 1 && r < this.world.height; r++) {
          for (let c = sc; c <= sc + 1 && c < this.world.width; c++) {
            this.world.grid[r * this.world.width + c] = SEM_OPEN_GROUND;
            this.world.collision[r * this.world.width + c] = 0;
          }
        }
        this.built.repaintGround(sr - 1, sc - 1, sr + 2, sc + 2);
      } else {
        this.world.grid[row * this.world.width + col] = SEM_OPEN_GROUND;
        this.world.collision[row * this.world.width + col] = 0;
        this.built.repaintGround(row - 1, col - 1, row + 1, col + 1);
      }
      this.built.rebuildStructures();
      this.updateStats();
      this.persistLocal();
      this.callbacks.onWorldChanged();
    }
  }

  private clearBuildingFootprint(b: BuildingSpec): void {
    for (let r = b.row0; r < b.row0 + b.height; r++) {
      for (let c = b.col0; c < b.col0 + b.width; c++) {
        this.world.grid[r * this.world.width + c] = SEM_OPEN_GROUND;
        this.world.collision[r * this.world.width + c] = 0;
      }
    }
  }

  private showBuildingInspector(b: BuildingSpec): void {
    this.selectedBuildingId = b.id;
    this.inspectorCard.style.display = 'block';
    const kinds = ['house_red_4x4', 'house_red_5x4', 'house_blue_4x4', 'house_grey_4x4', 'house_grey_5x4', 'pokecenter', 'pokemart', 'gym_5x4'];
    this.inspectorCard.innerHTML = `
      <div class="admin-label">Selected Building #${b.id} (${b.width}×${b.height})</div>
      <input id="insp-name" class="admin-input" type="text" value="${b.name.replace(/"/g, '&quot;')}" />
      <select id="insp-kind" class="admin-input">
        ${kinds.map((k) => `<option value="${k}" ${k === b.kind ? 'selected' : ''}>${k}</option>`).join('')}
      </select>
      <div class="admin-grid" style="margin-top:6px;">
        <button id="insp-apply" class="btn active">Apply</button>
        <button id="insp-delete" class="btn danger">Delete</button>
      </div>
    `;

    this.inspectorCard.querySelector('#insp-apply')!.addEventListener('click', () => {
      const target = this.world.buildings.find((x) => x.id === this.selectedBuildingId);
      if (!target) return;
      this.pushUndoSnapshot();
      target.name = (this.inspectorCard.querySelector('#insp-name') as HTMLInputElement).value.trim() || target.name;
      target.kind = (this.inspectorCard.querySelector('#insp-kind') as HTMLSelectElement).value;
      this.built.rebuildStructures();
      this.updateStats();
      this.persistLocal();
      this.callbacks.onWorldChanged();
      this.callbacks.showToast(`Updated ${target.name}`);
    });

    this.inspectorCard.querySelector('#insp-delete')!.addEventListener('click', () => {
      const idx = this.world.buildings.findIndex((x) => x.id === this.selectedBuildingId);
      if (idx === -1) return;
      this.pushUndoSnapshot();
      const removed = this.world.buildings.splice(idx, 1)[0];
      this.clearBuildingFootprint(removed);
      this.built.repaintGround(removed.row0 - 2, removed.col0 - 2, removed.row0 + removed.height + 1, removed.col0 + removed.width + 1);
      this.built.rebuildStructures();
      this.updateStats();
      this.persistLocal();
      this.callbacks.onWorldChanged();
      this.inspectorCard.style.display = 'none';
      this.selectedBuildingId = null;
      this.callbacks.showToast(`Deleted ${removed.name}`);
    });
  }

  private showSignInspector(signIdx: number): void {
    const s = this.world.signs[signIdx];
    this.inspectorCard.style.display = 'block';
    this.inspectorCard.innerHTML = `
      <div class="admin-label">Signpost (${s.row}, ${s.col})</div>
      <input id="insp-sign" class="admin-input" type="text" value="${s.label.replace(/"/g, '&quot;')}" />
      <div class="admin-grid" style="margin-top:6px;">
        <button id="insp-sign-save" class="btn active">Update</button>
        <button id="insp-sign-del" class="btn danger">Delete</button>
      </div>
    `;
    this.inspectorCard.querySelector('#insp-sign-save')!.addEventListener('click', () => {
      this.pushUndoSnapshot();
      s.label = (this.inspectorCard.querySelector('#insp-sign') as HTMLInputElement).value.trim() || s.label;
      this.persistLocal();
      this.callbacks.onWorldChanged();
      this.callbacks.showToast('Updated signpost');
    });
    this.inspectorCard.querySelector('#insp-sign-del')!.addEventListener('click', () => {
      this.pushUndoSnapshot();
      this.world.signs.splice(signIdx, 1);
      this.world.collision[s.row * this.world.width + s.col] = 0;
      this.built.rebuildStructures();
      this.updateStats();
      this.persistLocal();
      this.callbacks.onWorldChanged();
      this.inspectorCard.style.display = 'none';
      this.callbacks.showToast('Deleted signpost');
    });
  }

  public async saveToServer(): Promise<void> {
    this.persistLocal();
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      const token = this.callbacks.getAuthToken?.();
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await fetch('/api/admin/save-world', {
        method: 'POST',
        headers,
        body: JSON.stringify(this.world),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        this.callbacks.showToast(`Server save failed: ${data.error ?? res.status}`);
        return;
      }
      this.callbacks.showToast(`Saved live to server (${data.buildings} buildings) — refresh phone to see!`);
    } catch (err) {
      this.callbacks.showToast(`Save error: ${String(err)}`);
    }
  }

  private downloadJson(): void {
    const blob = new Blob([JSON.stringify(this.world)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'world.json';
    a.click();
    URL.revokeObjectURL(url);
    this.callbacks.showToast('Downloaded world.json');
  }

  private async resetDefault(): Promise<void> {
    localStorage.removeItem(STORAGE_KEY);
    await this.callbacks.onResetRequested();
    this.inspectorCard.style.display = 'none';
    this.callbacks.showToast('Reset to server world.json');
  }
}
