import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { buildGroundChunks, repaintGroundChunksInBounds, type AssetTextures, type GroundChunk } from './textures';
import { SEM_TALL_GRASS, type BuildingSpec, type NpcSpec, type WorldData } from './types';
import { spawnCampusNpcs } from './core/overworld';

function scaleQuadUVs(geom: THREE.BufferGeometry, repeatU: number, repeatV: number): THREE.BufferGeometry {
  const uv = geom.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, uv.getX(i) * repeatU, uv.getY(i) * repeatV);
  }
  uv.needsUpdate = true;
  return geom;
}

/** Build a sloped Paper-Mario / Gen-4 DS roof prism centered on top of a building footprint. */
function makeSlopedRoofGeometry(
  cx: number,
  cz: number,
  width: number,
  depth: number,
  wallH: number,
  roofH: number
): THREE.BufferGeometry {
  const oh = 0.14; // eaves overhang
  const x0 = cx - width / 2 - oh;
  const x1 = cx + width / 2 + oh;
  const z0 = cz - depth / 2 - oh;
  const z1 = cz + depth / 2 + oh;
  const y0 = wallH;
  const y1 = wallH + roofH;
  const insetZ = Math.min(depth * 0.28, 1.15);
  const rz0 = cz - depth / 2 + insetZ;
  const rz1 = cz + depth / 2 - insetZ;

  // 4 sloped skirts + 1 flat ridge top (triangles in CCW winding)
  const positions: number[] = [];
  const uvs: number[] = [];
  const normals: number[] = [];

  const pushQuad = (
    a: [number, number, number],
    b: [number, number, number],
    c: [number, number, number],
    d: [number, number, number],
    uScale: number,
    vScale: number
  ) => {
    const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const nx = ab[1] * ac[2] - ab[2] * ac[1];
    const ny = ab[2] * ac[0] - ab[0] * ac[2];
    const nz = ab[0] * ac[1] - ab[1] * ac[0];
    const len = Math.hypot(nx, ny, nz) || 1;
    const n: [number, number, number] = [nx / len, ny / len, nz / len];

    const verts = [a, b, c, a, c, d];
    const qUvs: [number, number][] = [
      [0, 0],
      [uScale, 0],
      [uScale, vScale],
      [0, 0],
      [uScale, vScale],
      [0, vScale],
    ];
    for (let i = 0; i < 6; i++) {
      positions.push(...verts[i]);
      normals.push(...n);
      uvs.push(...qUvs[i]);
    }
  };

  // South slope (+Z facing camera)
  pushQuad([x0, y0, z1], [x1, y0, z1], [x1 - oh * 0.6, y1, rz1], [x0 + oh * 0.6, y1, rz1], Math.max(1, width * 0.5), 1);
  // North slope (-Z)
  pushQuad([x1, y0, z0], [x0, y0, z0], [x0 + oh * 0.6, y1, rz0], [x1 - oh * 0.6, y1, rz0], Math.max(1, width * 0.5), 1);
  // West slope (-X)
  pushQuad([x0, y0, z0], [x0, y0, z1], [x0 + oh * 0.6, y1, rz1], [x0 + oh * 0.6, y1, rz0], Math.max(1, depth * 0.5), 1);
  // East slope (+X)
  pushQuad([x1, y0, z1], [x1, y0, z0], [x1 - oh * 0.6, y1, rz0], [x1 - oh * 0.6, y1, rz1], Math.max(1, depth * 0.5), 1);
  // Top ridge deck
  pushQuad(
    [x0 + oh * 0.6, y1, rz1],
    [x1 - oh * 0.6, y1, rz1],
    [x1 - oh * 0.6, y1, rz0],
    [x0 + oh * 0.6, y1, rz0],
    Math.max(1, width * 0.5),
    1
  );

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  return g;
}

type RoofPalette = 'red' | 'mint' | 'blue' | 'slate' | 'pokecenter' | 'pokemart' | 'gym';
type WallPalette = 'white' | 'sand' | 'cream';

function getBuildingPalettes(b: BuildingSpec): { roof: RoofPalette; wall: WallPalette } {
  if (b.kind === 'pokecenter') return { roof: 'pokecenter', wall: 'white' };
  if (b.kind === 'pokemart') return { roof: 'pokemart', wall: 'white' };
  if (b.kind.includes('gym')) return { roof: 'gym', wall: 'sand' };
  if (b.kind.includes('blue')) return { roof: 'blue', wall: 'cream' };
  if (b.kind.includes('grey')) {
    return b.id % 2 === 0
      ? { roof: 'mint', wall: 'cream' }
      : { roof: 'slate', wall: 'sand' };
  }
  return b.id % 3 === 0
    ? { roof: 'red', wall: 'cream' }
    : { roof: 'red', wall: 'white' };
}

function getWallHeight(b: BuildingSpec): number {
  if (b.kind === 'pokecenter' || b.kind === 'pokemart' || b.kind.includes('gym')) return 2.15;
  return b.width >= 5 ? 1.85 : 1.65;
}

export interface BuiltWorld {
  root: THREE.Group;
  doorHighlightMesh: THREE.Mesh;
  chunks: GroundChunk[];
  repaintGround: (minR: number, minC: number, maxR: number, maxC: number) => void;
  rebuildStructures: () => void;
  setBillboardYaw: (yawRad: number) => void;
}

export function buildWorldScene(
  world: WorldData,
  textures: AssetTextures,
  rawImages: Record<string, HTMLImageElement>
): BuiltWorld {
  const root = new THREE.Group();

  // 1. Chunked Crisp Pixel-Art Ground Plane (X = col, Z = row)
  const chunks = buildGroundChunks(world, rawImages.grassGround, rawImages.roadPath, 50);
  for (const ch of chunks) {
    const geom = new THREE.PlaneGeometry(ch.cols, ch.rows);
    geom.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshLambertMaterial({ map: ch.texture });
    const mesh = new THREE.Mesh(geom, mat);
    mesh.position.set(ch.c0 + ch.cols / 2, 0, ch.r0 + ch.rows / 2);
    mesh.receiveShadow = true;
    root.add(mesh);
  }

  const structuresGroup = new THREE.Group();
  root.add(structuresGroup);

  const wallMatsFront: Record<WallPalette, THREE.MeshLambertMaterial> = {
    white: new THREE.MeshLambertMaterial({ map: textures.wallWhiteFront, emissive: 0xffffff, emissiveIntensity: 0.12 }),
    sand: new THREE.MeshLambertMaterial({ map: textures.wallSandFront, emissive: 0xf7d98c, emissiveIntensity: 0.12 }),
    cream: new THREE.MeshLambertMaterial({ map: textures.wallCreamFront, emissive: 0xfff8e6, emissiveIntensity: 0.12 }),
  };
  const wallMatsSide: Record<WallPalette, THREE.MeshLambertMaterial> = {
    white: new THREE.MeshLambertMaterial({ map: textures.wallWhiteSide, emissive: 0xffffff, emissiveIntensity: 0.10 }),
    sand: new THREE.MeshLambertMaterial({ map: textures.wallSandSide, emissive: 0xf7d98c, emissiveIntensity: 0.10 }),
    cream: new THREE.MeshLambertMaterial({ map: textures.wallCreamSide, emissive: 0xfff8e6, emissiveIntensity: 0.10 }),
  };
  const roofMats: Record<RoofPalette, THREE.MeshLambertMaterial> = {
    red: new THREE.MeshLambertMaterial({ map: textures.roofRed, emissive: 0xee563e, emissiveIntensity: 0.16 }),
    mint: new THREE.MeshLambertMaterial({ map: textures.roofMint, emissive: 0x3ac692, emissiveIntensity: 0.16 }),
    blue: new THREE.MeshLambertMaterial({ map: textures.roofBlue, emissive: 0x408ef5, emissiveIntensity: 0.16 }),
    slate: new THREE.MeshLambertMaterial({ map: textures.roofSlate, emissive: 0x6882b2, emissiveIntensity: 0.14 }),
    pokecenter: new THREE.MeshLambertMaterial({ map: textures.roofCenter, emissive: 0xf2386c, emissiveIntensity: 0.20 }),
    pokemart: new THREE.MeshLambertMaterial({ map: textures.roofMart, emissive: 0x26a2f5, emissiveIntensity: 0.20 }),
    gym: new THREE.MeshLambertMaterial({ map: textures.roofGym, emissive: 0xf5b62a, emissiveIntensity: 0.18 }),
  };
  const doorMat = new THREE.MeshBasicMaterial({
    map: textures.doorWood,
    transparent: true,
    alphaTest: 0.45,
  });
  const treeMat = new THREE.MeshBasicMaterial({
    map: textures.treePine,
    transparent: true,
    alphaTest: 0.45,
    side: THREE.DoubleSide,
  });
  const tallGrassMat = new THREE.MeshBasicMaterial({
    map: textures.tallGrass,
    transparent: true,
    alphaTest: 0.45,
    side: THREE.DoubleSide,
  });
  const fenceMat = new THREE.MeshBasicMaterial({
    map: textures.fenceWhite,
    transparent: true,
    alphaTest: 0.45,
    side: THREE.DoubleSide,
  });
  const signMat = new THREE.MeshBasicMaterial({
    map: textures.signWood,
    transparent: true,
    alphaTest: 0.45,
    side: THREE.DoubleSide,
  });

  interface BillboardBatch {
    inst: THREE.InstancedMesh;
    points: Array<{ row: number; col: number }>;
    tiltX: number;
  }
  interface NpcBillboard {
    mesh: THREE.Mesh;
    row: number;
    col: number;
    tiltX: number;
  }
  let billboardBatches: BillboardBatch[] = [];
  let npcBillboards: NpcBillboard[] = [];
  let currentBillboardYaw = 0;

  const npcTextureCache = new Map<string, THREE.CanvasTexture>();
  const getNpcTexture = (sprite: string): THREE.CanvasTexture => {
    const existing = npcTextureCache.get(sprite);
    if (existing) return existing;
    const canvas = document.createElement('canvas');
    canvas.width = 16;
    canvas.height = 32;
    const ctx = canvas.getContext('2d')!;
    const tex = new THREE.CanvasTexture(canvas);
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestFilter;
    tex.colorSpace = THREE.SRGBColorSpace;
    const img = new Image();
    img.onload = () => {
      ctx.clearRect(0, 0, 16, 32);
      ctx.drawImage(img, 0, 0, 16, 32, 0, 0, 16, 32);
      tex.needsUpdate = true;
    };
    img.src = `/assets/ui/npcs/${sprite}.png`;
    npcTextureCache.set(sprite, tex);
    return tex;
  };

  const badgeTextureCache = new Map<string, THREE.CanvasTexture>();
  const getNpcBadgeTexture = (role: NpcSpec['role']): THREE.CanvasTexture | null => {
    if (role === 'guide') return null;
    const existing = badgeTextureCache.get(role);
    if (existing) return existing;
    const canvas = document.createElement('canvas');
    canvas.width = 24;
    canvas.height = 24;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = role === 'trainer' ? '#dc2626' : '#ec4899';
    ctx.beginPath();
    ctx.arc(12, 12, 10, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 14px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(role === 'trainer' ? '!' : '+', 12, 13);
    const tex = new THREE.CanvasTexture(canvas);
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestFilter;
    tex.colorSpace = THREE.SRGBColorSpace;
    badgeTextureCache.set(role, tex);
    return tex;
  };

  const applyBillboardBatchYaw = (batch: BillboardBatch, yawRad: number) => {
    const dummy = new THREE.Object3D();
    dummy.rotation.order = 'YXZ';
    dummy.rotation.set(batch.tiltX, yawRad, 0);
    batch.points.forEach((pt, idx) => {
      dummy.position.set(pt.col, 0, pt.row);
      dummy.updateMatrix();
      batch.inst.setMatrixAt(idx, dummy.matrix);
    });
    batch.inst.instanceMatrix.needsUpdate = true;
  };

  const applyNpcYaw = (yawRad: number) => {
    for (const n of npcBillboards) {
      n.mesh.rotation.order = 'YXZ';
      n.mesh.rotation.set(n.tiltX, yawRad, 0);
    }
  };

  const clearStructures = () => {
    billboardBatches = [];
    npcBillboards = [];
    while (structuresGroup.children.length > 0) {
      const child = structuresGroup.children.pop()!;
      if (child instanceof THREE.Mesh || child instanceof THREE.InstancedMesh) {
        child.geometry.dispose();
      }
    }
  };

  const populateStructures = () => {
    clearStructures();

    // 2. Merged 3D Building Walls & Sloped Roofs
    const frontWallBuckets: Record<WallPalette, THREE.BufferGeometry[]> = {
      white: [],
      sand: [],
      cream: [],
    };
    const sideWallBuckets: Record<WallPalette, THREE.BufferGeometry[]> = {
      white: [],
      sand: [],
      cream: [],
    };
    const roofBuckets: Record<RoofPalette, THREE.BufferGeometry[]> = {
      red: [],
      mint: [],
      blue: [],
      slate: [],
      pokecenter: [],
      pokemart: [],
      gym: [],
    };

    for (const b of world.buildings) {
      const cx = b.col0 + b.width / 2;
      const cz = b.row0 + b.height / 2;
      const wallH = getWallHeight(b);
      const roofH = b.kind === 'pokecenter' || b.kind.includes('gym') ? 1.15 : 0.95;
      const pal = getBuildingPalettes(b);

      const uFront = Math.max(1, Math.round(b.width / 2));
      const front = scaleQuadUVs(new THREE.PlaneGeometry(b.width, wallH), uFront, 1);
      front.translate(cx, wallH / 2, b.row0 + b.height);
      frontWallBuckets[pal.wall].push(front);

      const back = scaleQuadUVs(new THREE.PlaneGeometry(b.width, wallH), uFront, 1);
      back.rotateY(Math.PI);
      back.translate(cx, wallH / 2, b.row0);
      frontWallBuckets[pal.wall].push(back);

      const uSide = Math.max(1, Math.round(b.height / 2));
      const left = scaleQuadUVs(new THREE.PlaneGeometry(b.height, wallH), uSide, 1);
      left.rotateY(-Math.PI / 2);
      left.translate(b.col0, wallH / 2, cz);
      sideWallBuckets[pal.wall].push(left);

      const right = scaleQuadUVs(new THREE.PlaneGeometry(b.height, wallH), uSide, 1);
      right.rotateY(Math.PI / 2);
      right.translate(b.col0 + b.width, wallH / 2, cz);
      sideWallBuckets[pal.wall].push(right);

      roofBuckets[pal.roof].push(makeSlopedRoofGeometry(cx, cz, b.width, b.height, wallH, roofH));
    }

    (Object.keys(frontWallBuckets) as WallPalette[]).forEach((wk) => {
      if (frontWallBuckets[wk].length > 0) {
        structuresGroup.add(new THREE.Mesh(mergeGeometries(frontWallBuckets[wk], false), wallMatsFront[wk]));
      }
      if (sideWallBuckets[wk].length > 0) {
        structuresGroup.add(new THREE.Mesh(mergeGeometries(sideWallBuckets[wk], false), wallMatsSide[wk]));
      }
    });

    (Object.keys(roofBuckets) as RoofPalette[]).forEach((rk) => {
      const list = roofBuckets[rk];
      if (list.length === 0) return;
      structuresGroup.add(new THREE.Mesh(mergeGeometries(list, false), roofMats[rk]));
    });

    // 3. Instanced Door Overlays on South Facades
    if (world.buildings.length > 0) {
      const doorGeom = new THREE.PlaneGeometry(0.95, 1.15);
      const doors = new THREE.InstancedMesh(doorGeom, doorMat, world.buildings.length);
      const dummy = new THREE.Object3D();
      world.buildings.forEach((b, idx) => {
        dummy.position.set(b.doorCol + 0.5, 0.58, b.row0 + b.height + 0.025);
        dummy.rotation.set(0, 0, 0);
        dummy.updateMatrix();
        doors.setMatrixAt(idx, dummy.matrix);
      });
      doors.instanceMatrix.needsUpdate = true;
      structuresGroup.add(doors);
    }

    // 4. Instanced 2.5D Upright Billboards (rotate cleanly toward camera yaw like Paper Mario cutouts)
    const addBillboardInstanced = (
      points: Array<{ row: number; col: number }>,
      mat: THREE.MeshBasicMaterial,
      w: number,
      h: number,
      tiltX = -0.32
    ) => {
      if (points.length === 0) return;
      const geom = new THREE.PlaneGeometry(w, h);
      geom.translate(0, h / 2, 0);
      const inst = new THREE.InstancedMesh(geom, mat, points.length);
      const batch: BillboardBatch = { inst, points, tiltX };
      applyBillboardBatchYaw(batch, currentBillboardYaw);
      billboardBatches.push(batch);
      structuresGroup.add(inst);
    };

    addBillboardInstanced(world.trees, treeMat, 2.35, 3.55, -0.34);

    const tallGrassPts: Array<{ row: number; col: number }> = [];
    for (let r = 0; r < world.height; r++) {
      for (let c = 0; c < world.width; c++) {
        if (world.grid[r * world.width + c] === SEM_TALL_GRASS) {
          tallGrassPts.push({ row: r + 0.5, col: c + 0.5 });
        }
      }
    }
    addBillboardInstanced(tallGrassPts, tallGrassMat, 1.05, 1.05, -0.36);
    addBillboardInstanced(
      world.fences.map((f) => ({ row: f.row + 0.5, col: f.col + 0.5 })),
      fenceMat,
      1.0,
      0.95,
      -0.25
    );
    addBillboardInstanced(
      world.signs.map((s) => ({ row: s.row + 0.5, col: s.col + 0.5 })),
      signMat,
      0.95,
      0.95,
      -0.30
    );

    // 5. Overworld NPCs & Trainers
    const npcs = world.npcs ?? spawnCampusNpcs(world);
    const shadowGeom = new THREE.CircleGeometry(0.32, 12);
    shadowGeom.rotateX(-Math.PI / 2);
    const shadowMat = new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.34 });
    for (const npc of npcs) {
      const cx = npc.col + 0.5;
      const cz = npc.row + 0.5;
      const shadow = new THREE.Mesh(shadowGeom.clone(), shadowMat);
      shadow.position.set(cx, 0.02, cz);
      structuresGroup.add(shadow);

      const geom = new THREE.PlaneGeometry(0.95, 1.55);
      geom.translate(0, 0.775, 0);
      const mat = new THREE.MeshBasicMaterial({
        map: getNpcTexture(npc.sprite),
        transparent: true,
        alphaTest: 0.45,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(geom, mat);
      mesh.position.set(cx, 0, cz);
      structuresGroup.add(mesh);

      const badgeTex = getNpcBadgeTexture(npc.role);
      if (badgeTex) {
        const badgeGeom = new THREE.PlaneGeometry(0.42, 0.42);
        badgeGeom.translate(0, 1.78, 0.02);
        const badgeMesh = new THREE.Mesh(
          badgeGeom,
          new THREE.MeshBasicMaterial({ map: badgeTex, transparent: true, alphaTest: 0.25, side: THREE.DoubleSide })
        );
        mesh.add(badgeMesh);
      }

      npcBillboards.push({ mesh, row: npc.row, col: npc.col, tiltX: -0.28 });
    }
    applyNpcYaw(currentBillboardYaw);
  };

  populateStructures();

  // 5. Doorstep Highlight Ring (shown beneath nearby door tile)
  const ringGeom = new THREE.PlaneGeometry(0.95, 0.95);
  ringGeom.rotateX(-Math.PI / 2);
  const ringMat = new THREE.MeshBasicMaterial({
    color: 0xfacc15,
    transparent: true,
    opacity: 0.55,
  });
  const doorHighlightMesh = new THREE.Mesh(ringGeom, ringMat);
  doorHighlightMesh.position.y = 0.03;
  doorHighlightMesh.visible = false;
  root.add(doorHighlightMesh);

  return {
    root,
    doorHighlightMesh,
    chunks,
    repaintGround: (minR, minC, maxR, maxC) => repaintGroundChunksInBounds(chunks, world, minR, minC, maxR, maxC),
    rebuildStructures: populateStructures,
    setBillboardYaw: (yawRad: number) => {
      if (Math.abs(yawRad - currentBillboardYaw) < 0.002) return;
      currentBillboardYaw = yawRad;
      for (const batch of billboardBatches) {
        applyBillboardBatchYaw(batch, yawRad);
      }
      applyNpcYaw(yawRad);
    },
  };
}
