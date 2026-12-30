import {
  BOTTOM_OPTIONS,
  FIXED_COLOR_HEADGEAR,
  HAIR_OPTIONS,
  TOP_OPTIONS,
  type ColorRamp,
  type HairStyleId,
  type HeadgearId,
  type TrainerGender,
  type TrainerProfile,
} from './trainerProfile';

export interface BakedCharacterOutput {
  bakedCardCanvas: HTMLCanvasElement;
  bakedWalkCanvas: HTMLCanvasElement;
  cardDataUrl: string;
  frontDataUrl: string;
  backDataUrl: string;
  isModularLayered: boolean;
}

export interface ModularLayerSources {
  cardBase?: HTMLImageElement;
  cardHair?: HTMLImageElement;
  cardHeadgear?: HTMLImageElement;
  walkBase?: HTMLImageElement;
  walkHair?: HTMLImageElement;
  walkHeadgear?: HTMLImageElement;
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const full = clean.length === 3 ? clean.replace(/(.)/g, '$1$1') : clean;
  const n = parseInt(full, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) * 0.5;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return [h * 60, s, l];
}

function hslToRgb(hDeg: number, s: number, l: number): [number, number, number] {
  const h = (((hDeg % 360) + 360) % 360) / 360;
  const sat = Math.max(0, Math.min(1, s));
  const lig = Math.max(0, Math.min(1, l));
  if (sat === 0) {
    const v = Math.round(lig * 255);
    return [v, v, v];
  }
  const q = lig < 0.5 ? lig * (1 + sat) : lig + sat - lig * sat;
  const p = 2 * lig - q;
  const hue2rgb = (tIn: number) => {
    let t = tIn;
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return [
    Math.round(hue2rgb(h + 1 / 3) * 255),
    Math.round(hue2rgb(h) * 255),
    Math.round(hue2rgb(h - 1 / 3) * 255),
  ];
}

/**
 * Contrast-preserving HSL recolor:
 * Uses source pixel's perceptual Lightness (L = (max+min)/2, immune to Rec.601 Red/Blue bias!)
 * mapped cleanly around `target.base` with pixel-art hue-shifting & full crisp specular highs/deep shadows.
 */
function recolorPreservingContrast(
  r: number,
  g: number,
  b: number,
  srcMidL: number,
  ramp: ColorRamp,
  satScale = 1.0
): [number, number, number] {
  const [, srcS, srcL] = rgbToHsl(r, g, b);
  const [br, bg, bb] = hexToRgb(ramp.base);
  const [tH, tS, tL] = rgbToHsl(br, bg, bb);

  // Preserve original shading delta relative to region midtone!
  const deltaL = srcL - srcMidL;
  const outL = Math.max(0.08, Math.min(0.94, tL + deltaL * 1.08));

  // Subtle classic pixel-art hue shift (warmer highs, deeper cool shadows)
  const hueShift = deltaL > 0.08 ? -8 : deltaL < -0.08 ? 10 : 0;
  // Blend saturation cleanly so crisp near-white highlights keep sparkle
  const sFactor = srcL > 0.80 ? Math.max(0.25, 1 - (srcL - 0.80) * 3.5) : 1.0;
  const outS = Math.max(0, Math.min(1, tS * Math.min(1.15, Math.max(0.55, srcS * 1.25)) * satScale * sFactor));

  return hslToRgb(tH + hueShift, outS, outL);
}

/** Contrast-preserving recolor specifically for neutral grayscale overlays (Hair / Hats). */
function recolorGrayscaleContrast(r: number, g: number, b: number, ramp: ColorRamp): [number, number, number] {
  const [, , srcL] = rgbToHsl(r, g, b);
  const [br, bg, bb] = hexToRgb(ramp.base);
  const [tH, tS, tL] = rgbToHsl(br, bg, bb);

  // Grayscale sheet has highlights around L=0.85, base around L=0.58, shadow around L=0.35
  const deltaL = srcL - 0.58;
  const outL = Math.max(0.10, Math.min(0.95, tL + deltaL * 1.10));
  const hueShift = deltaL > 0.12 ? -10 : deltaL < -0.10 ? 12 : 0;
  const sFactor = srcL > 0.82 ? Math.max(0.25, 1 - (srcL - 0.82) * 3.8) : 1.0;
  return hslToRgb(tH + hueShift, tS * sFactor, outL);
}

function isLockedOutlineOrWhite(r: number, g: number, b: number): boolean {
  const maxC = Math.max(r, g, b);
  const minC = Math.min(r, g, b);
  const spread = maxC - minC;
  if (maxC < 48 && spread < 26) return true;
  if (minC > 224 && spread < 24) return true;
  return false;
}

/** Recolor single-part 3-tone neutral grayscale overlay (Hair / Headgear) -> ColorRamp, keeping outlines & sheen! */
function recolorGrayscaleOverlay(
  src: HTMLImageElement | HTMLCanvasElement,
  ramp: ColorRamp
): HTMLCanvasElement {
  const w = src instanceof HTMLImageElement ? src.naturalWidth || 160 : src.width;
  const h = src instanceof HTMLImageElement ? src.naturalHeight || 224 : src.height;
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, w);
  canvas.height = Math.max(1, h);
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(src, 0, 0, w, h);
  const imgData = ctx.getImageData(0, 0, w, h);
  const d = imgData.data;

  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 128) continue;
    const r = d[i];
    const g = d[i + 1];
    const b = d[i + 2];
    if (r < 48 && g < 48 && b < 48) continue;
    const [nr, ng, nb] = recolorGrayscaleContrast(r, g, b, ramp);
    d[i] = nr;
    d[i + 1] = ng;
    d[i + 2] = nb;
  }

  ctx.putImageData(imgData, 0, 0);
  return canvas;
}

/** Recolor reserved flat key colors on Bald Base+Outfit sheet with full HSL contrast preservation. */
function recolorReservedBaseLayer(
  src: HTMLImageElement | HTMLCanvasElement,
  profile: TrainerProfile
): HTMLCanvasElement {
  const w = src instanceof HTMLImageElement ? src.naturalWidth || 160 : src.width;
  const h = src instanceof HTMLImageElement ? src.naturalHeight || 224 : src.height;
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, w);
  canvas.height = Math.max(1, h);
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(src, 0, 0, w, h);
  const imgData = ctx.getImageData(0, 0, w, h);
  const d = imgData.data;

  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 128) continue;
    const r = d[i];
    const g = d[i + 1];
    const b = d[i + 2];
    if (isLockedOutlineOrWhite(r, g, b)) continue;

    let out: [number, number, number] | null = null;
    if (r > 105 && g < 115 && b < 115 && r - g > 42 && r - b > 42) {
      // Reserved RED -> Jacket / Vest / Top (mid L of key red ~ 0.52)
      out = recolorPreservingContrast(r, g, b, 0.54, profile.ramps.jacket);
    } else if (b > 105 && b - r > 32 && b - g > 14) {
      // Reserved BLUE -> Pants / Shorts / Shoes (mid L of key blue ~ 0.52)
      out = recolorPreservingContrast(r, g, b, 0.52, profile.ramps.pants);
    } else if (g > 96 && g - r > 24 && g - b > 22) {
      // Reserved GREEN -> Backpack / Sling / Satchel (mid L of key green ~ 0.48)
      out = recolorPreservingContrast(r, g, b, 0.48, profile.ramps.backpack);
    } else if (r > 170 && g > 115 && b > 82 && r > g && g >= b - 4 && r - g < 76) {
      // Warm PEACH -> Skin (mid L ~ 0.80)
      out = recolorPreservingContrast(r, g, b, 0.80, profile.ramps.skin, 1.0);
    }

    if (out) {
      d[i] = out[0];
      d[i + 1] = out[1];
      d[i + 2] = out[2];
    }
  }

  ctx.putImageData(imgData, 0, 0);
  return canvas;
}

/**
 * Paint styled 4-direction chibi pixel hair (with #231F20 outline + highlight/base/shadow tones)
 * directly onto the bald `walk_base_*` sprite so walk hats NEVER sit on a bald skull!
 */
function paintChibiWalkHair(canvas: HTMLCanvasElement, profile: TrainerProfile): void {
  const ctx = canvas.getContext('2d');
  if (!ctx || canvas.width < 128 || canvas.height < 128) return;

  const outline = '#231f20';
  const hi = profile.ramps.hair.highlight;
  const mid = profile.ramps.hair.base;
  const sh = profile.ramps.hair.shadow;

  const hairId = profile.hairId;
  const hasLongSides = hairId === 'bob' || hairId === 'wavy';
  const hasPonytail = hairId === 'ponytail';

  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 4; col++) {
      const bob = col === 1 || col === 3 ? -1 : 0;
      const x0 = col * 32;
      const y0 = row * 32 + bob;

      const px = (dx: number, dy: number, c: string) => {
        ctx.fillStyle = c;
        ctx.fillRect(x0 + dx, y0 + dy, 1, 1);
      };
      const bar = (dx: number, dy: number, w: number, h: number, c: string) => {
        ctx.fillStyle = c;
        ctx.fillRect(x0 + dx, y0 + dy, w, h);
      };

      if (row === 0) {
        // DOWN: Full top hair cap + wispy front bangs above eyes + temple framing
        bar(10, 4, 12, 1, outline);
        bar(9, 5, 14, 1, outline);
        bar(10, 5, 12, 1, hi);
        bar(9, 6, 14, 2, mid);
        bar(11, 6, 8, 1, hi);
        // Bangs & temple wisps
        bar(9, 8, 14, 2, mid);
        bar(11, 10, 2, 1, mid);
        bar(15, 10, 2, 1, mid);
        bar(19, 10, 2, 1, mid);
        bar(9, 8, 1, 5, outline);
        bar(22, 8, 1, 5, outline);
        bar(10, 9, 1, 4, sh);
        bar(21, 9, 1, 4, sh);
        if (hasLongSides) {
          bar(8, 10, 1, 7, outline);
          bar(9, 10, 2, 6, sh);
          bar(23, 10, 1, 7, outline);
          bar(21, 10, 2, 6, sh);
        }
        if (hairId === 'spiky') {
          px(10, 3, outline);
          px(14, 3, outline);
          px(19, 3, outline);
          px(11, 4, hi);
          px(15, 4, hi);
          px(18, 4, hi);
        }
        if (hasPonytail) {
          bar(21, 5, 3, 2, outline);
          bar(22, 7, 2, 6, sh);
          bar(24, 7, 1, 5, outline);
        }
      } else if (row === 1) {
        // UP: Complete back-of-head hair coverage
        bar(10, 4, 12, 1, outline);
        bar(9, 5, 14, 11, mid);
        bar(11, 6, 10, 2, hi);
        bar(9, 14, 14, 2, sh);
        bar(8, 6, 1, 10, outline);
        bar(23, 6, 1, 10, outline);
        bar(10, 16, 12, 1, outline);
        if (hasLongSides) {
          bar(9, 15, 14, 3, sh);
          bar(9, 18, 14, 1, outline);
        }
        if (hasPonytail) {
          bar(13, 8, 6, 10, mid);
          bar(14, 9, 4, 7, hi);
          bar(12, 9, 1, 9, outline);
          bar(19, 9, 1, 9, outline);
          bar(13, 18, 6, 1, outline);
        }
      } else if (row === 2) {
        // LEFT: Side crown + temple lock + back nape hair
        bar(10, 4, 11, 1, outline);
        bar(9, 5, 13, 4, mid);
        bar(11, 6, 7, 1, hi);
        bar(17, 8, 6, 7, mid);
        bar(19, 9, 3, 5, sh);
        bar(22, 6, 1, 9, outline);
        bar(10, 8, 3, 3, mid); // front bang
        if (hasLongSides) {
          bar(18, 14, 4, 4, sh);
          bar(22, 14, 1, 4, outline);
        }
        if (hasPonytail) {
          bar(22, 7, 3, 7, mid);
          bar(25, 8, 1, 6, outline);
        }
      } else {
        // RIGHT: Mirror side crown + nape hair
        bar(11, 4, 11, 1, outline);
        bar(10, 5, 13, 4, mid);
        bar(14, 6, 7, 1, hi);
        bar(9, 8, 6, 7, mid);
        bar(10, 9, 3, 5, sh);
        bar(9, 6, 1, 9, outline);
        bar(19, 8, 3, 3, mid); // front bang
        if (hasLongSides) {
          bar(10, 14, 4, 4, sh);
          bar(9, 14, 1, 4, outline);
        }
        if (hasPonytail) {
          bar(7, 7, 3, 7, mid);
          bar(6, 8, 1, 6, outline);
        }
      }
    }
  }
}

/** Recolor legacy unified 4x4 overworld walk sheet (`char_player_walk_sheet.png`) when walk base isn't used. */
function recolorLegacyWalkSheet(
  baseImg: HTMLImageElement | HTMLCanvasElement,
  profile: TrainerProfile
): HTMLCanvasElement {
  const w = baseImg instanceof HTMLImageElement ? baseImg.naturalWidth || 128 : baseImg.width;
  const h = baseImg instanceof HTMLImageElement ? baseImg.naturalHeight || 128 : baseImg.height;
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, w);
  canvas.height = Math.max(1, h);
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(baseImg, 0, 0, w, h);
  const imgData = ctx.getImageData(0, 0, w, h);
  const d = imgData.data;
  const cellH = Math.max(1, Math.floor(h / 4));

  for (let py = 0; py < h; py++) {
    const cellY = py % cellH;
    for (let px = 0; px < w; px++) {
      const i = (py * w + px) * 4;
      if (d[i + 3] < 128) continue;
      const r = d[i];
      const g = d[i + 1];
      const b = d[i + 2];
      if (isLockedOutlineOrWhite(r, g, b)) continue;

      let out: [number, number, number] | null = null;
      if (r > 125 && g < 118 && b < 112 && r - g > 52 && r - b > 52) {
        if (cellY < Math.round(cellH * 0.44)) {
          const capRamp =
            profile.headgearId === 'none'
              ? profile.ramps.hair
              : FIXED_COLOR_HEADGEAR.has(profile.headgearId)
                ? getNoveltyWalkCapRamp(profile.headgearId, profile.ramps.headgear)
                : profile.ramps.headgear;
          out = recolorPreservingContrast(r, g, b, 0.54, capRamp);
        } else {
          out = recolorPreservingContrast(r, g, b, 0.54, profile.ramps.jacket);
        }
      } else if (b > 105 && b - r > 30 && b - g > 12) {
        out = recolorPreservingContrast(r, g, b, 0.50, profile.ramps.pants);
      } else if (
        r > 160 &&
        g > 130 &&
        b < 95 &&
        r - b > 75 &&
        Math.abs(r - g) < 70 &&
        cellY >= Math.round(cellH * 0.42)
      ) {
        out = recolorPreservingContrast(r, g, b, 0.65, profile.ramps.backpack);
      } else if (
        r > 180 &&
        g > 130 &&
        g < 228 &&
        b > 102 &&
        r > g &&
        g > b &&
        r - g < 70 &&
        cellY >= Math.round(cellH * 0.36) &&
        cellY <= Math.round(cellH * 0.78)
      ) {
        out = recolorPreservingContrast(r, g, b, 0.80, profile.ramps.skin);
      } else if (r > 65 && r < 168 && g > 36 && g < 120 && b < 90 && r - b > 22 && r >= g) {
        out = recolorPreservingContrast(r, g, b, 0.42, profile.ramps.hair);
      }

      if (out) {
        d[i] = out[0];
        d[i + 1] = out[1];
        d[i + 2] = out[2];
      }
    }
  }

  ctx.putImageData(imgData, 0, 0);
  return canvas;
}

function getNoveltyWalkCapRamp(headgearId: HeadgearId, fallback: ColorRamp): ColorRamp {
  switch (headgearId) {
    case 'cone':
      return { id: 'cone', label: 'Cone', highlight: '#ff9248', base: '#f97316', shadow: '#c2410c' };
    case 'tophat':
      return { id: 'tophat', label: 'TopHat', highlight: '#52525b', base: '#27272a', shadow: '#09090b' };
    case 'banana':
    case 'crown':
      return { id: 'gold', label: 'Gold', highlight: '#fef08a', base: '#facc15', shadow: '#ca8a04' };
    case 'frog':
      return { id: 'frog', label: 'Frog', highlight: '#86efac', base: '#22c55e', shadow: '#15803d' };
    case 'magikarp':
      return { id: 'karp', label: 'Karp', highlight: '#fca5a5', base: '#ef4444', shadow: '#b91c1c' };
    case 'tinfoil':
      return { id: 'foil', label: 'Foil', highlight: '#f1f5f9', base: '#cbd5e1', shadow: '#64748b' };
    default:
      return fallback;
  }
}

function recolorBattleBackSheet(
  src: HTMLImageElement,
  profile: TrainerProfile
): HTMLCanvasElement {
  const w = src.naturalWidth || 64;
  const h = src.naturalHeight || 320;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;

  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(src, 0, 0, w, h);
  const imgData = ctx.getImageData(0, 0, w, h);
  const d = imgData.data;

  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 128) continue;
    const r = d[i];
    const g = d[i + 1];
    const b = d[i + 2];
    if (isLockedOutlineOrWhite(r, g, b)) continue;

    const py = Math.floor(i / 4 / w) % 64;
    let out: [number, number, number] | null = null;
    if (r > 180 && g > 130 && b > 95 && r > g && g >= b - 8) {
      // Skin
      out = recolorPreservingContrast(r, g, b, 0.80, profile.ramps.skin, 1.0);
    } else if (r >= 80 && r <= 160 && g >= 50 && g <= 115 && b <= 90 && r > g && g > b) {
      // Hair (brown tones)
      out = recolorPreservingContrast(r, g, b, 0.42, profile.ramps.hair);
    } else if (r > 165 && g > 120 && b < 120 && r - b > 60) {
      // Yellow/tan backpack
      out = recolorPreservingContrast(r, g, b, 0.62, profile.ramps.backpack);
    } else if (r > 160 && g < 130 && b < 120 && r - g > 45) {
      // Red cap (upper head) or vest (torso)
      out = recolorPreservingContrast(
        r,
        g,
        b,
        0.58,
        py < 28 ? profile.ramps.headgear : profile.ramps.jacket
      );
    } else if (b > 110 && b - r > 20) {
      // Navy/blue undershirt or trim
      out = recolorPreservingContrast(r, g, b, 0.45, profile.ramps.jacket);
    }

    if (out) {
      d[i] = out[0];
      d[i + 1] = out[1];
      d[i + 2] = out[2];
    }
  }

  ctx.putImageData(imgData, 0, 0);
  return canvas;
}

/**
 * Unified Offscreen Character Baker:
 * Contrast-preserving HSL recolor + 3-layer Z-order composition
 * (`Base+Outfit` -> `Hair` -> `Headgear`) across both Card Portrait & 4x4 Walk Sprite.
 */
export class SpriteBaker {
  private readonly layerImages = new Map<string, HTMLImageElement>();
  private onLoadCb?: () => void;

  constructor(private readonly legacyWalkImg: HTMLImageElement) {
    this.registerLayerImg('walk_base_boy', '/assets/ui/v2/layers/walk_base_boy.png');
    this.registerLayerImg('walk_base_girl', '/assets/ui/v2/layers/walk_base_girl.png');
    TOP_OPTIONS.forEach((t) => {
      this.registerLayerImg(`walk_top_${t.id}`, `/assets/ui/v2/layers/walk_top_${t.id}.png`);
    });
    BOTTOM_OPTIONS.forEach((b) => {
      this.registerLayerImg(`walk_bottom_${b.id}`, `/assets/ui/v2/layers/walk_bottom_${b.id}.png`);
    });
    HAIR_OPTIONS.forEach((h) => {
      this.registerLayerImg(`walk_hair_${h.id}`, `/assets/ui/v2/layers/walk_hair_${h.id}.png`);
    });
    for (const mid of [
      'cap',
      'beanie',
      'visor',
      'glasses',
      'shades',
      'headphones',
      'bandana',
      'scarf',
      'backpack',
      'crown',
      'halo',
      'horns',
    ] as const) {
      this.registerLayerImg(`walk_misc_${mid}`, `/assets/ui/v2/layers/walk_misc_${mid}.png`);
    }
    for (const hid of ['beret', 'cone', 'tophat', 'banana', 'propeller', 'magikarp', 'frog', 'tinfoil'] as const) {
      this.registerLayerImg(`walk_hat_${hid}`, `/assets/ui/v2/layers/walk_hat_${hid}.png`);
    }
    this.registerLayerImg('card_base_boy', '/assets/ui/v2/layers/card_base_boy.png');
    this.registerLayerImg('card_base_girl', '/assets/ui/v2/layers/card_base_girl.png');
    TOP_OPTIONS.forEach((t) => {
      this.registerLayerImg(`card_top_${t.id}`, `/assets/ui/v2/layers/card_top_${t.id}.png`);
    });
    BOTTOM_OPTIONS.forEach((b) => {
      this.registerLayerImg(`card_bottom_${b.id}`, `/assets/ui/v2/layers/card_bottom_${b.id}.png`);
    });
    HAIR_OPTIONS.forEach((h) => {
      this.registerLayerImg(`card_hair_${h.id}`, `/assets/ui/v2/layers/card_hair_${h.id}.png`);
    });
    for (const mid of [
      'glasses',
      'shades',
      'headphones',
      'bandana',
      'scarf',
      'backpack',
      'halo',
      'horns',
    ] as const) {
      this.registerLayerImg(`card_misc_${mid}`, `/assets/ui/v2/layers/card_misc_${mid}.png`);
    }
    for (const hid of [
      'cap',
      'beanie',
      'beret',
      'visor',
      'cone',
      'tophat',
      'banana',
      'crown',
      'propeller',
      'magikarp',
      'frog',
      'tinfoil',
    ] as const) {
      this.registerLayerImg(`card_hat_${hid}`, `/assets/ui/v2/layers/card_hat_${hid}.png`);
    }
    this.registerLayerImg('battle_back_boy', '/assets/ui/trainers/red_back_sheet.png');
    this.registerLayerImg('battle_back_girl', '/assets/ui/trainers/leaf_back_sheet.png');
  }

  private registerLayerImg(key: string, src: string): void {
    const im = new Image();
    im.onload = () => this.onLoadCb?.();
    im.src = src;
    this.layerImages.set(key, im);
  }

  public preloadAll(onAnyLoaded?: () => void): void {
    this.onLoadCb = onAnyLoaded;
  }

  private getReadyImg(key: string): HTMLImageElement | undefined {
    const im = this.layerImages.get(key);
    return im && im.complete && im.naturalWidth > 0 ? im : undefined;
  }

  public static getDefaultGenderPreset(gender: TrainerGender): { hairId: HairStyleId } {
    return { hairId: gender === 'girl' ? 'wavy' : 'spiky' };
  }

  public bakeCharacterAssets(
    profile: TrainerProfile,
    modularOverrides?: ModularLayerSources
  ): BakedCharacterOutput {
    const miscId = profile.miscId ?? profile.headgearId;
    const topId = profile.topId ?? 'jacket';
    const bottomId = profile.bottomId ?? (profile.gender === 'girl' ? 'skirt' : 'jeans');

    // 1. Overworld 4x4 Walk Canvas (Base -> Bottom -> Top -> Hair -> Misc)
    const walkBase =
      modularOverrides?.walkBase ??
      this.getReadyImg(`walk_base_${profile.gender}`) ??
      this.getReadyImg('walk_base_boy');
    const walkBottom = this.getReadyImg(`walk_bottom_${bottomId}`);
    const walkTop = this.getReadyImg(`walk_top_${topId}`);
    const walkHair = modularOverrides?.walkHair ?? this.getReadyImg(`walk_hair_${profile.hairId}`);
    const walkMisc =
      miscId === 'none'
        ? undefined
        : modularOverrides?.walkHeadgear ??
          this.getReadyImg(`walk_misc_${miscId}`) ??
          this.getReadyImg(`walk_hat_${miscId}`);

    let bakedWalkCanvas: HTMLCanvasElement;
    if (walkBase) {
      bakedWalkCanvas = recolorReservedBaseLayer(walkBase, profile);
      const ctx = bakedWalkCanvas.getContext('2d');
      if (ctx) {
        ctx.imageSmoothingEnabled = false;
        if (walkBottom) {
          ctx.drawImage(recolorGrayscaleOverlay(walkBottom, profile.ramps.pants), 0, 0);
        }
        if (walkTop) {
          ctx.drawImage(recolorGrayscaleOverlay(walkTop, profile.ramps.jacket), 0, 0);
        }
        if (walkHair) {
          ctx.drawImage(recolorGrayscaleOverlay(walkHair, profile.ramps.hair), 0, 0);
        } else {
          paintChibiWalkHair(bakedWalkCanvas, profile);
        }
        if (walkMisc) {
          const miscRamp = miscId === 'backpack' ? profile.ramps.backpack : profile.ramps.headgear;
          ctx.drawImage(
            FIXED_COLOR_HEADGEAR.has(miscId) ? walkMisc : recolorGrayscaleOverlay(walkMisc, miscRamp),
            0,
            0
          );
        }
      }
    } else {
      bakedWalkCanvas = recolorLegacyWalkSheet(this.legacyWalkImg, profile);
    }

    // 2. Full-Body Card Portrait Canvas (160x224: Base -> Bottom -> Top -> Hair -> Misc)
    const cardBase =
      modularOverrides?.cardBase ??
      this.getReadyImg(profile.gender === 'girl' ? 'card_base_girl' : 'card_base_boy') ??
      this.getReadyImg('card_base_boy');
    const cardBottom = this.getReadyImg(`card_bottom_${bottomId}`);
    const cardTop = this.getReadyImg(`card_top_${topId}`);
    const cardHair = modularOverrides?.cardHair ?? this.getReadyImg(`card_hair_${profile.hairId}`);
    const cardMisc =
      miscId === 'none'
        ? undefined
        : modularOverrides?.cardHeadgear ??
          this.getReadyImg(`card_misc_${miscId}`) ??
          this.getReadyImg(`card_hat_${miscId}`);

    let bakedCardCanvas: HTMLCanvasElement;
    if (cardBase) {
      bakedCardCanvas = recolorReservedBaseLayer(cardBase, profile);
      const cardCtx = bakedCardCanvas.getContext('2d');
      if (cardCtx) {
        cardCtx.imageSmoothingEnabled = false;
        if (cardBottom) {
          cardCtx.drawImage(recolorGrayscaleOverlay(cardBottom, profile.ramps.pants), 0, 0);
        }
        if (cardTop) {
          cardCtx.drawImage(recolorGrayscaleOverlay(cardTop, profile.ramps.jacket), 0, 0);
        }
        if (cardHair) {
          cardCtx.drawImage(recolorGrayscaleOverlay(cardHair, profile.ramps.hair), 0, 0);
        }
        if (cardMisc) {
          const miscRamp = miscId === 'backpack' ? profile.ramps.backpack : profile.ramps.headgear;
          cardCtx.drawImage(
            FIXED_COLOR_HEADGEAR.has(miscId)
              ? cardMisc
              : recolorGrayscaleOverlay(cardMisc, miscRamp),
            0,
            0
          );
        }
      }
    } else {
      bakedCardCanvas = document.createElement('canvas');
      bakedCardCanvas.width = 160;
      bakedCardCanvas.height = 224;
      const cardCtx = bakedCardCanvas.getContext('2d');
      if (cardCtx) {
        cardCtx.imageSmoothingEnabled = false;
        const fw = bakedWalkCanvas.width / 4;
        const fh = bakedWalkCanvas.height / 4;
        cardCtx.drawImage(bakedWalkCanvas, 0, 0, fw, fh, 12, 36, 136, 172);
      }
    }

    // 3. 5-frame Battle Back-Throw Sheet (64x320) recolored to player's ramps
    const battleBackImg = this.getReadyImg(
      profile.gender === 'girl' ? 'battle_back_girl' : 'battle_back_boy'
    );
    let backDataUrl = '';
    if (battleBackImg) {
      backDataUrl = recolorBattleBackSheet(battleBackImg, profile).toDataURL('image/png');
    } else {
      const c = document.createElement('canvas');
      c.width = 64;
      c.height = 64;
      const g = c.getContext('2d');
      if (g) {
        g.imageSmoothingEnabled = false;
        const fw = bakedWalkCanvas.width / 4;
        const fh = bakedWalkCanvas.height / 4;
        g.drawImage(bakedWalkCanvas, 0, fh, fw, fh, 0, 0, 64, 64);
      }
      backDataUrl = c.toDataURL('image/png');
    }

    const cardDataUrl = bakedCardCanvas.toDataURL('image/png');

    return {
      bakedCardCanvas,
      bakedWalkCanvas,
      cardDataUrl,
      frontDataUrl: cardDataUrl,
      backDataUrl,
      isModularLayered: Boolean(walkBase && walkTop && walkBottom && walkHair),
    };
  }
}

export function drawBakedWalkFrame(
  targetCanvas: HTMLCanvasElement,
  bakedWalkCanvas: HTMLCanvasElement,
  colIdx: number,
  rowIdx: number
): void {
  const ctx = targetCanvas.getContext('2d');
  if (!ctx) return;
  const fw = bakedWalkCanvas.width / 4;
  const fh = bakedWalkCanvas.height / 4;
  ctx.clearRect(0, 0, targetCanvas.width, targetCanvas.height);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(
    bakedWalkCanvas,
    colIdx * fw,
    rowIdx * fh,
    fw,
    fh,
    0,
    0,
    targetCanvas.width,
    targetCanvas.height
  );
}
