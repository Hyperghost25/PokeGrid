import * as THREE from 'three';
import type { Direction, WorldData } from './types';

const DIR_ROW: Record<Direction, number> = {
  down: 0,
  up: 1,
  left: 2,
  right: 3,
};

const DIR_DELTA: Record<Direction, [number, number]> = {
  down: [1, 0],
  up: [-1, 0],
  left: [0, -1],
  right: [0, 1],
};

export class PlayerController {
  public readonly group: THREE.Group;
  private readonly spriteMat: THREE.MeshBasicMaterial;
  private readonly spriteTex: THREE.Texture;
  private readonly playerMesh: THREE.Mesh;
  private readonly compassCone: THREE.Mesh;

  public row: number;
  public col: number;
  public renderRow: number;
  public renderCol: number;
  public facing: Direction = 'down';
  private cameraYawRad = 0;

  private moving = false;
  private fromRow = 0;
  private fromCol = 0;
  private toRow = 0;
  private toCol = 0;
  private moveProgress = 0;
  private stepToggle = 0;
  private readonly tilesPerSec = 4.0;

  constructor(world: WorldData, playerSheetTex: THREE.Texture) {
    this.row = world.playerStart[0];
    this.col = world.playerStart[1];
    this.renderRow = this.row;
    this.renderCol = this.col;

    this.spriteTex = playerSheetTex.clone();
    this.spriteTex.repeat.set(0.25, 0.25);
    this.spriteTex.needsUpdate = true;
    this.applySheetFrame(0, 0);

    this.group = new THREE.Group();

    // Soft pixel ground shadow beneath feet
    const shadowGeom = new THREE.CircleGeometry(0.38, 12);
    shadowGeom.rotateX(-Math.PI / 2);
    shadowGeom.scale(1.0, 1.0, 0.65);
    const shadowMat = new THREE.MeshBasicMaterial({
      color: 0x0f172a,
      transparent: true,
      opacity: 0.42,
    });
    const shadow = new THREE.Mesh(shadowGeom, shadowMat);
    shadow.position.y = 0.025;
    this.group.add(shadow);

    // Google Maps-style directional compass cone flat on ground
    const coneSpan = (68 * Math.PI) / 180;
    const coneGeom = new THREE.RingGeometry(0.18, 2.05, 24, 1, Math.PI / 2 - coneSpan / 2, coneSpan);
    coneGeom.rotateX(-Math.PI / 2);
    const coneMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.compassCone = new THREE.Mesh(coneGeom, coneMat);
    this.compassCone.position.y = 0.032;
    this.compassCone.visible = false;
    this.group.add(this.compassCone);

    // Upright Gen-4 DS billboard avatar (1.28 x 1.28 tiles bottom-anchored)
    const geom = new THREE.PlaneGeometry(1.32, 1.32);
    geom.translate(0, 0.66, 0);
    this.spriteMat = new THREE.MeshBasicMaterial({
      map: this.spriteTex,
      transparent: true,
      alphaTest: 0.45,
      side: THREE.DoubleSide,
    });
    this.playerMesh = new THREE.Mesh(geom, this.spriteMat);
    this.playerMesh.rotation.order = 'YXZ';
    this.playerMesh.rotation.x = -0.34;
    this.group.add(this.playerMesh);

    this.syncTransform();
  }

  private getCameraRelativeRow(dir: Direction): number {
    // World azimuth clockwise from North (-Z): up=0, right=90, down=180, left=270
    const worldDeg: Record<Direction, number> = { up: 0, right: 90, down: 180, left: 270 };
    const camHeadingDeg = ((-this.cameraYawRad * 180) / Math.PI) % 360;
    const rel = (((worldDeg[dir] - camHeadingDeg) % 360) + 360) % 360;
    if (rel >= 315 || rel < 45) return DIR_ROW.up;
    if (rel >= 45 && rel < 135) return DIR_ROW.right;
    if (rel >= 135 && rel < 225) return DIR_ROW.down;
    return DIR_ROW.left;
  }

  private applySheetFrame(colIdx: number, rowIdx: number): void {
    // Three.js UV origin is bottom-left; row 0 (DOWN) is top of 4x4 sheet -> offset.y = 0.75
    this.spriteTex.offset.set(colIdx * 0.25, 1.0 - (rowIdx + 1) * 0.25);
  }

  public setCameraYaw(yawRad: number): void {
    this.cameraYawRad = yawRad;
    this.playerMesh.rotation.y = yawRad;
    if (!this.moving) {
      this.applySheetFrame(0, this.getCameraRelativeRow(this.facing));
    }
  }

  private syncTransform(): void {
    this.group.position.set(this.renderCol + 0.5, 0, this.renderRow + 0.5);
  }

  public isMoving(): boolean {
    return this.moving;
  }

  public setCustomSheetCanvas(canvas: HTMLCanvasElement): void {
    this.spriteTex.image = canvas;
    this.spriteTex.magFilter = THREE.NearestFilter;
    this.spriteTex.minFilter = THREE.NearestFilter;
    this.spriteTex.colorSpace = THREE.SRGBColorSpace;
    this.spriteTex.repeat.set(0.25, 0.25);
    this.spriteTex.needsUpdate = true;
    this.applySheetFrame(0, this.getCameraRelativeRow(this.facing));
  }

  public setFacing(dir: Direction): void {
    this.facing = dir;
    if (!this.moving) {
      this.applySheetFrame(0, this.getCameraRelativeRow(dir));
    }
  }

  public setCompassCone(mapAngleDeg: number | null): void {
    if (mapAngleDeg === null) {
      this.compassCone.visible = false;
      return;
    }
    this.compassCone.visible = true;
    this.compassCone.rotation.y = (-mapAngleDeg * Math.PI) / 180;
  }

  public snapTo(row: number, col: number, world: WorldData): boolean {
    if (row < 0 || row >= world.height || col < 0 || col >= world.width) return false;
    if (world.collision[row * world.width + col] !== 0) return false;
    this.moving = false;
    this.row = row;
    this.col = col;
    this.renderRow = row;
    this.renderCol = col;
    this.applySheetFrame(0, this.getCameraRelativeRow(this.facing));
    this.syncTransform();
    return true;
  }

  public tryStep(dir: Direction, world: WorldData): { started: boolean; bumped: boolean } {
    if (this.moving) return { started: false, bumped: false };
    this.facing = dir;
    const [dr, dc] = DIR_DELTA[dir];
    const nr = this.row + dr;
    const nc = this.col + dc;

    if (nr < 0 || nr >= world.height || nc < 0 || nc >= world.width || world.collision[nr * world.width + nc] !== 0) {
      this.applySheetFrame(0, this.getCameraRelativeRow(dir));
      return { started: false, bumped: true };
    }

    this.moving = true;
    this.fromRow = this.row;
    this.fromCol = this.col;
    this.toRow = nr;
    this.toCol = nc;
    this.moveProgress = 0;
    this.stepToggle = 1 - this.stepToggle;
    return { started: true, bumped: false };
  }

  public update(dt: number): { finishedStep: boolean } {
    if (!this.moving) {
      this.applySheetFrame(0, this.getCameraRelativeRow(this.facing));
      return { finishedStep: false };
    }

    this.moveProgress += dt * this.tilesPerSec;
    const rowIdx = this.getCameraRelativeRow(this.facing);
    if (this.moveProgress >= 1.0) {
      this.moving = false;
      this.row = this.toRow;
      this.col = this.toCol;
      this.renderRow = this.toRow;
      this.renderCol = this.toCol;
      this.applySheetFrame(0, rowIdx);
      this.syncTransform();
      return { finishedStep: true };
    }

    // 4-frame cycle: [IDLE(0), STEP_A(1), IDLE(2), STEP_B(3)]
    const walkCol = this.moveProgress < 0.72 ? (this.stepToggle === 0 ? 1 : 3) : 2;
    this.applySheetFrame(walkCol, rowIdx);

    const t = this.moveProgress;
    this.renderRow = this.fromRow + (this.toRow - this.fromRow) * t;
    this.renderCol = this.fromCol + (this.toCol - this.fromCol) * t;
    this.syncTransform();
    return { finishedStep: false };
  }
}
