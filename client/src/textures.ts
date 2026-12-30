import * as THREE from 'three';
import {
  SEM_BUILDING,
  SEM_OPEN_GROUND,
  SEM_ROAD_MAIN,
  SEM_ROAD_PATH,
  SEM_ROAD_RESIDENTIAL,
  SEM_WATER,
  type WorldData,
} from './types';

export interface AssetTextures {
  grassGround: THREE.Texture;
  roadPath: THREE.Texture;
  wallWhiteFront: THREE.Texture;
  wallWhiteSide: THREE.Texture;
  wallSandFront: THREE.Texture;
  wallSandSide: THREE.Texture;
  wallCreamFront: THREE.Texture;
  wallCreamSide: THREE.Texture;
  roofRed: THREE.Texture;
  roofMint: THREE.Texture;
  roofBlue: THREE.Texture;
  roofSlate: THREE.Texture;
  roofCenter: THREE.Texture;
  roofMart: THREE.Texture;
  roofGym: THREE.Texture;
  tallGrass: THREE.Texture;
  treePine: THREE.Texture;
  fenceWhite: THREE.Texture;
  signWood: THREE.Texture;
  doorWood: THREE.Texture;
  playerSheet: THREE.Texture;
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = (err) => reject(new Error(`Failed to load ${url}: ${String(err)}`));
    img.src = url;
  });
}

function makeCrispTexture(img: HTMLImageElement, repeat = false): THREE.Texture {
  const tex = new THREE.Texture(img);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.colorSpace = THREE.SRGBColorSpace;
  if (repeat) {
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
  }
  tex.needsUpdate = true;
  return tex;
}

/** Recolor a textured roof tile cleanly while preserving crisp FireRed highlights and mortar lines. */
function makeRecoloredTexture(img: HTMLImageElement, targetRgb: [number, number, number]): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = img.width;
  c.height = img.height;
  const ctx = c.getContext('2d')!;
  ctx.drawImage(img, 0, 0);
  const id = ctx.getImageData(0, 0, c.width, c.height);
  const d = id.data;
  for (let i = 0; i < d.length; i += 4) {
    const lum = (0.36 * d[i] + 0.44 * d[i + 1] + 0.20 * d[i + 2]) / 128.0;
    d[i] = Math.max(0, Math.min(255, Math.round(targetRgb[0] * lum)));
    d[i + 1] = Math.max(0, Math.min(255, Math.round(targetRgb[1] * lum)));
    d[i + 2] = Math.max(0, Math.min(255, Math.round(targetRgb[2] * lum)));
  }
  ctx.putImageData(id, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}

/** Retint cream wall pixels while keeping dark outlines and bright blue windows intact. */
function makeWallVariantTexture(img: HTMLImageElement, wallMult: [number, number, number], boost = 14): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = img.width;
  c.height = img.height;
  const ctx = c.getContext('2d')!;
  ctx.drawImage(img, 0, 0);
  const id = ctx.getImageData(0, 0, c.width, c.height);
  const d = id.data;
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i];
    const g = d[i + 1];
    const b = d[i + 2];
    const isWindowBlue = b > r + 15 && b > 100;
    const isDarkOutline = r < 75 && g < 75 && b < 75;
    if (isWindowBlue) {
      // Brighten FireRed sky-blue window glass
      d[i] = Math.min(255, Math.round(r * 0.85));
      d[i + 1] = Math.min(255, Math.round(g * 1.15 + 15));
      d[i + 2] = Math.min(255, Math.round(b * 1.25 + 25));
    } else if (!isDarkOutline) {
      d[i] = Math.max(0, Math.min(255, Math.round(r * wallMult[0] + boost)));
      d[i + 1] = Math.max(0, Math.min(255, Math.round(g * wallMult[1] + boost)));
      d[i + 2] = Math.max(0, Math.min(255, Math.round(b * wallMult[2] + boost)));
    }
  }
  ctx.putImageData(id, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}

export async function loadAllAssetTextures(): Promise<{
  textures: AssetTextures;
  rawImages: Record<string, HTMLImageElement>;
}> {
  const files = {
    grassGround: '/assets/tex_grass_ground.png',
    roadPath: '/assets/tex_road_path.png',
    wallFront: '/assets/tex_building_wall_front.png',
    wallSide: '/assets/tex_building_wall_side.png',
    roofRed: '/assets/tex_building_roof_red.png',
    tallGrass: '/assets/prop_tall_grass.png',
    treePine: '/assets/prop_tree_pine.png',
    fenceWhite: '/assets/prop_fence_white.png',
    signWood: '/assets/prop_sign_wood.png',
    doorWood: '/assets/prop_door_wood.png',
    playerSheet: '/assets/char_player_walk_sheet.png',
  } as const;

  const entries = await Promise.all(
    Object.entries(files).map(async ([k, path]) => [k, await loadImage(path)] as const)
  );
  const rawImages = Object.fromEntries(entries);

  return {
    rawImages,
    textures: {
      grassGround: makeCrispTexture(rawImages.grassGround, true),
      roadPath: makeCrispTexture(rawImages.roadPath, true),
      wallWhiteFront: makeWallVariantTexture(rawImages.wallFront, [1.0, 1.03, 1.08], 18),
      wallWhiteSide: makeWallVariantTexture(rawImages.wallSide, [1.0, 1.03, 1.08], 18),
      wallSandFront: makeWallVariantTexture(rawImages.wallFront, [1.08, 0.94, 0.66], 10),
      wallSandSide: makeWallVariantTexture(rawImages.wallSide, [1.08, 0.94, 0.66], 10),
      wallCreamFront: makeWallVariantTexture(rawImages.wallFront, [1.06, 1.01, 0.88], 16),
      wallCreamSide: makeWallVariantTexture(rawImages.wallSide, [1.06, 1.01, 0.88], 16),
      roofRed: makeRecoloredTexture(rawImages.roofRed, [238, 86, 62]),
      roofMint: makeRecoloredTexture(rawImages.roofRed, [58, 198, 146]),
      roofBlue: makeRecoloredTexture(rawImages.roofRed, [64, 142, 245]),
      roofSlate: makeRecoloredTexture(rawImages.roofRed, [104, 130, 178]),
      roofCenter: makeRecoloredTexture(rawImages.roofRed, [242, 56, 108]),
      roofMart: makeRecoloredTexture(rawImages.roofRed, [38, 162, 245]),
      roofGym: makeRecoloredTexture(rawImages.roofRed, [245, 182, 42]),
      tallGrass: makeCrispTexture(rawImages.tallGrass, false),
      treePine: makeCrispTexture(rawImages.treePine, false),
      fenceWhite: makeCrispTexture(rawImages.fenceWhite, false),
      signWood: makeCrispTexture(rawImages.signWood, false),
      doorWood: makeCrispTexture(rawImages.doorWood, false),
      playerSheet: makeCrispTexture(rawImages.playerSheet, false),
    },
  };
}

/** Pre-tint a 32x32 HTMLImageElement into an offscreen canvas for tile variants (curbs, residential stone, water). */
function makeTintedTileCanvas(
  img: HTMLImageElement,
  brightnessShift: number,
  colorMult: [number, number, number]
): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = img.width;
  c.height = img.height;
  const ctx = c.getContext('2d')!;
  ctx.drawImage(img, 0, 0);
  const id = ctx.getImageData(0, 0, c.width, c.height);
  const d = id.data;
  for (let i = 0; i < d.length; i += 4) {
    d[i] = Math.max(0, Math.min(255, Math.round(d[i] * colorMult[0] + brightnessShift)));
    d[i + 1] = Math.max(0, Math.min(255, Math.round(d[i + 1] * colorMult[1] + brightnessShift)));
    d[i + 2] = Math.max(0, Math.min(255, Math.round(d[i + 2] * colorMult[2] + brightnessShift)));
  }
  ctx.putImageData(id, 0, 0);
  return c;
}

export interface GroundChunk {
  r0: number;
  c0: number;
  rows: number;
  cols: number;
  canvas: HTMLCanvasElement;
  texture: THREE.CanvasTexture;
  repaint: (world: WorldData) => void;
}

/**
 * Bake crisp 32px-per-tile chunked ground textures (50x50 tiles = 1600x1600px per chunk)
 * so every pixel of grass/road art stays razor sharp and supports fast localized Admin repaints.
 */
export function buildGroundChunks(
  world: WorldData,
  grassImg: HTMLImageElement,
  roadImg: HTMLImageElement,
  chunkSize = 50
): GroundChunk[] {
  const tilePx = 32;
  // Vibrant FireRed-calibrated grass & road tiles (no dull olive or washed checkerboard)
  const grassLush = makeTintedTileCanvas(grassImg, 12, [0.92, 1.18, 0.96]);
  const grassPad = makeTintedTileCanvas(grassImg, -4, [0.80, 1.06, 0.86]);
  const resRoadVariant = makeTintedTileCanvas(roadImg, 28, [1.02, 1.00, 0.90]);
  const mainRoadVariant = makeTintedTileCanvas(roadImg, 6, [1.08, 0.96, 0.72]);

  const paintChunkCanvas = (
    wData: WorldData,
    canvas: HTMLCanvasElement,
    r0: number,
    c0: number,
    rows: number,
    cols: number
  ) => {
    const { width, height, grid } = wData;
    const isRoad = (r: number, c: number): boolean => {
      if (r < 0 || r >= height || c < 0 || c >= width) return false;
      const v = grid[r * width + c];
      return v === SEM_ROAD_RESIDENTIAL || v === SEM_ROAD_MAIN || v === SEM_ROAD_PATH;
    };
    const isBuilding = (r: number, c: number): boolean => {
      if (r < 0 || r >= height || c < 0 || c >= width) return false;
      return grid[r * width + c] === SEM_BUILDING;
    };
    const isNearBuilding = (r: number, c: number): boolean => {
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          if (isBuilding(r + dr, c + dc)) return true;
        }
      }
      return false;
    };

    const ctx = canvas.getContext('2d')!;
    ctx.imageSmoothingEnabled = false;

    for (let dr = 0; dr < rows; dr++) {
      const r = r0 + dr;
      for (let dc = 0; dc < cols; dc++) {
        const c = c0 + dc;
        const sem = grid[r * width + c];
        const px = dc * tilePx;
        const py = dr * tilePx;

        if (sem === SEM_WATER) {
          ctx.fillStyle = '#2589ff';
          ctx.fillRect(px, py, tilePx, tilePx);
          continue;
        }

        if (sem === SEM_ROAD_MAIN) {
          ctx.drawImage(mainRoadVariant, px, py);
        } else if (sem === SEM_ROAD_RESIDENTIAL || sem === SEM_ROAD_PATH) {
          ctx.drawImage(resRoadVariant, px, py);
        } else if (sem === SEM_OPEN_GROUND && isNearBuilding(r, c)) {
          ctx.drawImage(grassPad, px, py);
        } else {
          ctx.drawImage(grassLush, px, py);
        }

        if (sem === SEM_ROAD_MAIN || sem === SEM_ROAD_RESIDENTIAL || sem === SEM_ROAD_PATH) {
          ctx.fillStyle = sem === SEM_ROAD_MAIN ? '#a67638' : '#409e58';
          if (!isRoad(r - 1, c)) ctx.fillRect(px, py, tilePx, 2);
          if (!isRoad(r + 1, c)) ctx.fillRect(px, py + tilePx - 2, tilePx, 2);
          if (!isRoad(r, c - 1)) ctx.fillRect(px, py, 2, tilePx);
          if (!isRoad(r, c + 1)) ctx.fillRect(px + tilePx - 2, py, 2, tilePx);
        } else if (sem !== SEM_BUILDING && isBuilding(r - 1, c)) {
          ctx.fillStyle = 'rgba(18, 48, 28, 0.28)';
          ctx.fillRect(px, py, tilePx, 6);
        }
      }
    }
  };

  const { width, height } = world;
  const chunks: GroundChunk[] = [];
  for (let r0 = 0; r0 < height; r0 += chunkSize) {
    const rows = Math.min(chunkSize, height - r0);
    for (let c0 = 0; c0 < width; c0 += chunkSize) {
      const cols = Math.min(chunkSize, width - c0);
      const canvas = document.createElement('canvas');
      canvas.width = cols * tilePx;
      canvas.height = rows * tilePx;
      paintChunkCanvas(world, canvas, r0, c0, rows, cols);

      const tex = new THREE.CanvasTexture(canvas);
      tex.magFilter = THREE.NearestFilter;
      tex.minFilter = THREE.NearestFilter;
      tex.generateMipmaps = false;
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.needsUpdate = true;

      chunks.push({
        r0,
        c0,
        rows,
        cols,
        canvas,
        texture: tex,
        repaint: (wData: WorldData) => {
          paintChunkCanvas(wData, canvas, r0, c0, rows, cols);
          tex.needsUpdate = true;
        },
      });
    }
  }

  return chunks;
}

export function repaintGroundChunksInBounds(
  chunks: GroundChunk[],
  world: WorldData,
  minR: number,
  minC: number,
  maxR: number,
  maxC: number
): void {
  for (const ch of chunks) {
    const r1 = ch.r0 + ch.rows - 1;
    const c1 = ch.c0 + ch.cols - 1;
    if (r1 >= minR && ch.r0 <= maxR && c1 >= minC && ch.c0 <= maxC) {
      ch.repaint(world);
    }
  }
}
