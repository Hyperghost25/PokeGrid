import type { AnimSpriteFrame, AnimSpriteTemplate, CompiledAnimStep } from '../data/fireredTypes.ts';

export interface ArenaAnchor {
  x: number;
  y: number;
}

export interface BattleArenaLayout {
  player: ArenaAnchor;
  enemy: ArenaAnchor;
  gbaScale: number;
}

export const DEFAULT_ARENA_LAYOUT: BattleArenaLayout = {
  player: { x: 70, y: 218 },
  enemy: { x: 405, y: 86 },
  gbaScale: 1.85,
};

export interface SourceFrameRect {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
}

/**
 * Compute exact GBA pixel source rectangle from an 8x8 tile index and OAM frame size.
 * Handles 1-column vertical strips (lightning, scratch), horizontal strips (torn_metal),
 * and 2D 8x8 tile grids (orbs, ice_crystals, small_bubbles, mud_sand).
 */
export function computeGbaFrameRect(
  tileIdx: number,
  frameW: number,
  frameH: number,
  imgW: number,
  imgH: number
): SourceFrameRect {
  const safeFw = Math.max(8, Math.min(frameW || imgW, imgW));
  const safeFh = Math.max(8, Math.min(frameH || imgH, imgH));
  const tilesPerFrame = Math.max(1, (safeFw >> 3) * (safeFh >> 3));

  if (imgW <= safeFw) {
    const frameIdx = Math.floor(tileIdx / tilesPerFrame);
    const maxRows = Math.max(1, Math.floor(imgH / safeFh));
    return {
      sx: 0,
      sy: (frameIdx % maxRows) * safeFh,
      sw: safeFw,
      sh: safeFh,
    };
  }

  if (imgH <= safeFh && imgW % safeFw === 0) {
    const frameIdx = Math.floor(tileIdx / tilesPerFrame);
    const maxCols = Math.max(1, Math.floor(imgW / safeFw));
    return {
      sx: (frameIdx % maxCols) * safeFw,
      sy: 0,
      sw: safeFw,
      sh: safeFh,
    };
  }

  // 2D tile grid (tiles laid out left-to-right, top-to-bottom in 8x8 tiles)
  const tilesPerRow = Math.max(1, imgW >> 3);
  const col = tileIdx % tilesPerRow;
  const row = Math.floor(tileIdx / tilesPerRow);
  const sx = Math.min(Math.max(0, imgW - safeFw), col * 8);
  const sy = Math.min(Math.max(0, imgH - safeFh), row * 8);
  return { sx, sy, sw: safeFw, sh: safeFh };
}

export interface EvaluatedSpriteFrame {
  frame: AnimSpriteFrame;
  finished: boolean;
}

export function resolveTemplateFrame(
  template: AnimSpriteTemplate,
  animIdx: number,
  ageFrames: number,
  defaultTotalDur: number
): EvaluatedSpriteFrame {
  const seqObj = template.anims[animIdx] ?? template.anims[0];
  if (!seqObj || seqObj.frames.length === 0) {
    return {
      frame: { tile: 0, dur: defaultTotalDur },
      finished: ageFrames >= defaultTotalDur,
    };
  }

  const totalSeqDur = seqObj.frames.reduce((acc, f) => acc + Math.max(1, f.dur), 0);
  if (!seqObj.loop && ageFrames >= totalSeqDur) {
    return {
      frame: seqObj.frames[seqObj.frames.length - 1]!,
      finished: true,
    };
  }

  const localFrame = seqObj.loop ? ageFrames % Math.max(1, totalSeqDur) : ageFrames;
  let accum = 0;
  for (const fr of seqObj.frames) {
    accum += Math.max(1, fr.dur);
    if (localFrame < accum) {
      return { frame: fr, finished: false };
    }
  }
  return {
    frame: seqObj.frames[seqObj.frames.length - 1]!,
    finished: !seqObj.loop,
  };
}

export interface EvaluatedSpriteDraw {
  tag: string;
  fw: number;
  fh: number;
  x: number;
  y: number;
  tile: number;
  hFlip: boolean;
  vFlip: boolean;
  alpha: number;
  scaleX: number;
  scaleY: number;
  rotDeg: number;
}

export interface ScheduledSpriteSpawn {
  step: CompiledAnimStep;
  template: AnimSpriteTemplate;
  instanceIdx: number;
  attackerSide: 'player' | 'enemy';
}

function numArg(args: ReadonlyArray<number | string> | undefined, i: number, fallback = 0): number {
  const v = args?.[i];
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function animTotalDuration(template: AnimSpriteTemplate, animIdx: number, fallback: number): number {
  const seq = template.anims[animIdx] ?? template.anims[0];
  if (!seq || seq.frames.length === 0 || seq.loop) return fallback;
  return Math.max(8, seq.frames.reduce((s, f) => s + Math.max(1, f.dur), 0));
}

/**
 * Evaluate a single spawned pokefirered SpriteTemplate at age `age` (in 60Hz GBA frames).
 * Returns null once the sprite has expired/finished.
 */
export function evaluateSpawnedSprite(
  spawn: ScheduledSpriteSpawn,
  currentFrame: number,
  layout: BattleArenaLayout = DEFAULT_ARENA_LAYOUT
): EvaluatedSpriteDraw | null {
  const age = currentFrame - spawn.step.f;
  if (age < 0) return null;

  const { template, step, attackerSide, instanceIdx } = spawn;
  if (!template.tag || template.fw <= 0 || template.fh <= 0) return null;

  const scale = layout.gbaScale;
  const isPlayerAtk = attackerSide === 'player';
  const dir = isPlayerAtk ? 1 : -1;
  const atk = isPlayerAtk ? layout.player : layout.enemy;
  const tgt = isPlayerAtk ? layout.enemy : layout.player;
  const whoCenter = step.who === 'attacker' ? atk : tgt;
  const args = step.args ?? [];
  const cb = template.cb;

  // Determine anim sequence index, lifetime, and kinematics based on pokefirered callback
  let animIdx = 0;
  let lifetime = animTotalDuration(template, 0, 26);
  let x = tgt.x;
  let y = tgt.y;
  let hFlip = false;
  let vFlip = false;
  let alpha = 1;
  let rotDeg = 0;
  let scaleX = 1;
  let scaleY = 1;

  if (cb === 'AnimLightning') {
    x = tgt.x + numArg(args, 0) * scale * dir;
    y = tgt.y + numArg(args, 1) * scale;
    const res = resolveTemplateFrame(template, 0, age, 28);
    if (res.finished) return null;
    // Slight GBA flicker on impact frame
    alpha = res.frame.tile >= 32 && age % 2 === 1 ? 0.85 : 1;
    return {
      tag: template.tag,
      fw: template.fw,
      fh: template.fh,
      x,
      y,
      tile: res.frame.tile,
      hFlip: !isPlayerAtk || !!res.frame.hFlip,
      vFlip: !!res.frame.vFlip,
      alpha,
      scaleX,
      scaleY,
      rotDeg,
    };
  } else if (cb === 'AnimRoarNoiseLine') {
    lifetime = 14;
    if (age >= lifetime) return null;
    const mode = numArg(args, 2);
    if (mode === 2) animIdx = 1;
    const ox = numArg(args, 0) * dir * scale;
    const oy = numArg(args, 1) * scale;
    const vx = 2.5 * dir * scale;
    const vy = mode === 0 ? -2.5 * scale : mode === 1 ? 2.5 * scale : 0;
    if (mode === 1) vFlip = true;
    hFlip = !isPlayerAtk;
    x = atk.x + ox + vx * age;
    y = atk.y + oy + vy * age;
  } else if (cb === 'AnimBite') {
    const dur = Math.max(8, numArg(args, 5, 10));
    lifetime = dur * 2;
    if (age >= lifetime) return null;
    const stepIdx = age < dur ? age : lifetime - age;
    const dx = (numArg(args, 3, 0) / 256) * scale * stepIdx;
    const dy = (numArg(args, 4, 0) / 256) * scale * stepIdx;
    x = tgt.x + numArg(args, 0) * scale * dir + dx;
    y = tgt.y + numArg(args, 1) * scale + dy;
    if (numArg(args, 2) !== 0) rotDeg = 180;
  } else if (cb === 'AnimConfusionDuck') {
    lifetime = 54;
    if (age >= lifetime) return null;
    const startAngle = numArg(args, 2, instanceIdx * 51);
    const speed = numArg(args, 3, 3) * dir;
    const ang = (((startAngle + speed * age) & 255) / 256) * Math.PI * 2;
    animIdx = isPlayerAtk ? 1 : 0;
    hFlip = Math.cos(ang) > 0;
    x = whoCenter.x + numArg(args, 0) * scale + Math.cos(ang) * 30 * scale;
    y = whoCenter.y + numArg(args, 1) * scale * 2 + Math.sin(ang) * 10 * scale;
  } else if (cb === 'AnimLetterZ') {
    lifetime = 42;
    if (age >= lifetime) return null;
    const p = age / lifetime;
    x = atk.x + numArg(args, 0) * dir * scale + dir * p * 22 * scale;
    y = atk.y + numArg(args, 1) * scale - p * 30 * scale;
    alpha = p > 0.75 ? 1 - (p - 0.75) * 4 : 1;
    scaleX = 0.8 + p * 0.4;
    scaleY = scaleX;
  } else if (cb === 'AnimBurnFlame') {
    lifetime = 26;
    if (age >= lifetime) return null;
    const p = age / lifetime;
    const sx = tgt.x + (numArg(args, 0, -24) + (instanceIdx - 1) * 12) * scale;
    const sy = tgt.y + numArg(args, 1, 24) * scale;
    const tx = tgt.x + numArg(args, 2, 24) * scale;
    const ty = tgt.y - numArg(args, 3, 24) * scale;
    x = sx + (tx - sx) * p * 0.5;
    y = sy - Math.abs(sy - ty) * p * 0.75;
    alpha = p > 0.75 ? (1 - p) * 4 : 1;
  } else if (
    cb === 'TranslateAnimSpriteToTargetMonLocation' ||
    cb === 'AnimThrowProjectile' ||
    cb === 'AnimMissileArc' ||
    cb === 'AnimToTargetInSinWave' ||
    cb === 'AnimTranslateLinearSingleSineWave' ||
    cb === 'AnimDragonFireToTarget' ||
    cb === 'AnimWaterGunProjectile' ||
    cb === 'AnimFlamethrowerFlame' ||
    cb === 'AnimEmber' ||
    cb === 'AnimRazorLeaf' ||
    cb === 'AnimWeatherBallDown' ||
    cb === 'AnimShadowBall' ||
    cb === 'AnimPsychicBeam' ||
    cb === 'AnimTranslateLinearAndFlicker' ||
    cb === 'AnimTranslateLinearAndFlicker_Flipped'
  ) {
    const isDownOnly = cb === 'AnimWeatherBallDown';
    const rawDur = numArg(args, 4, 0) > 4 && numArg(args, 4, 0) <= 60 ? numArg(args, 4, 22) : numArg(args, 2, 20);
    lifetime = cb === 'AnimFlamethrowerFlame' ? 20 : Math.max(14, Math.min(36, rawDur > 5 ? rawDur : 22));
    if (age >= lifetime) return null;
    const p = age / lifetime;
    if (isDownOnly) {
      x = tgt.x + numArg(args, 0) * scale;
      y = tgt.y - (1 - p) * 70 * scale;
    } else {
      const sx = atk.x + numArg(args, 0) * dir * scale * 0.5;
      const sy = atk.y + numArg(args, 1) * scale * 0.5;
      const tx = tgt.x + (cb === 'AnimFlamethrowerFlame' ? 0 : numArg(args, 2) * dir * scale * 0.5);
      const ty = tgt.y + (cb === 'AnimFlamethrowerFlame' ? 0 : numArg(args, 3) * scale * 0.5);
      const arcBoost = cb === 'AnimMissileArc' || cb === 'AnimThrowProjectile' ? Math.sin(p * Math.PI) * 34 : 0;
      const sinWave =
        cb === 'AnimToTargetInSinWave' || cb === 'AnimFlamethrowerFlame' || cb === 'AnimTranslateLinearSingleSineWave'
          ? Math.sin(p * Math.PI * 4 + instanceIdx * 0.9) * 14
          : 0;
      x = sx + (tx - sx) * p;
      y = sy + (ty - sy) * p - arcBoost + sinWave;
    }
    if (cb.includes('Flicker') && age % 3 === 2) alpha = 0.35;
  } else if (
    cb === 'AnimMovePowderParticle' ||
    cb === 'AnimFlyingParticle' ||
    cb === 'AnimFallingRock' ||
    cb === 'AnimHailContinue' ||
    cb === 'AnimWaterDroplet' ||
    cb === 'AnimBubbleEffect' ||
    cb === 'AnimSwirlingSnowball'
  ) {
    lifetime = 32;
    if (age >= lifetime) return null;
    const p = age / lifetime;
    const baseX = tgt.x + numArg(args, 0, ((instanceIdx % 5) - 2) * 14) * scale * dir;
    const baseY = tgt.y + Math.min(0, numArg(args, 1, -24)) * scale;
    x = baseX + Math.sin(p * Math.PI * 3 + instanceIdx) * 14;
    y = baseY + p * 44 * scale;
    alpha = p > 0.8 ? (1 - p) * 5 : 1;
  } else if (
    cb === 'AnimPowerAbsorptionOrb' ||
    cb === 'AnimSolarBeamBigOrb' ||
    cb === 'AnimParticleInVortex' ||
    cb === 'AnimSwallowBlueOrb'
  ) {
    lifetime = 22;
    if (age >= lifetime) return null;
    const p = age / lifetime;
    const ox = numArg(args, 0, Math.cos(instanceIdx * 1.3) * 34) * scale;
    const oy = numArg(args, 1, Math.sin(instanceIdx * 1.3) * 34) * scale;
    const inv = cb === 'AnimPowerAbsorptionOrb' || cb === 'AnimSwallowBlueOrb' ? 1 - p : p;
    x = whoCenter.x + ox * inv;
    y = whoCenter.y + oy * inv;
    scaleX = 0.7 + inv * 0.4;
    scaleY = scaleX;
  } else if (cb === 'AnimThunderWave' || cb === 'AnimElectricBoltSegment' || cb === 'AnimSparkElectricity' || cb === 'AnimThunderboltOrb') {
    lifetime = animTotalDuration(template, 0, 22);
    if (age >= lifetime) return null;
    const ox = numArg(args, 0, ((instanceIdx % 3) - 1) * 14) * scale * dir;
    const oy = numArg(args, 1, ((Math.floor(instanceIdx / 3) % 3) - 1) * 14) * scale;
    x = whoCenter.x + ox;
    y = whoCenter.y + oy;
    alpha = age % 4 === 3 ? 0.55 : 1;
  } else if (cb === 'AnimHitSplatBasic' || cb === 'AnimHitSplatPersistent' || cb === 'AnimBasicHitSplat') {
    const onTgt = args[2] === 'target' || args[2] !== 0;
    const anchor = onTgt ? tgt : atk;
    x = anchor.x + numArg(args, 0) * scale * dir;
    y = anchor.y + numArg(args, 1) * scale;
    lifetime = animTotalDuration(template, 0, 18);
    if (age >= lifetime) return null;
  } else {
    // Default anchored particle sprite (Scratch, ClawSlash, Cut, Lick, Anger, Healing, SwordsDance, etc.)
    const useTarget =
      step.who === 'target' ||
      args.includes('target') ||
      !cb.includes('Attacker');
    const anchor = useTarget ? tgt : atk;
    x = anchor.x + numArg(args, 0) * scale * dir;
    y = anchor.y + numArg(args, 1) * scale;
    lifetime = animTotalDuration(template, 0, 24);
    if (age >= lifetime) return null;
  }

  const res = resolveTemplateFrame(template, animIdx, age, lifetime);
  if (res.finished && age >= lifetime) return null;

  return {
    tag: template.tag,
    fw: template.fw,
    fh: template.fh,
    x,
    y,
    tile: res.frame.tile,
    hFlip: hFlip !== !!res.frame.hFlip,
    vFlip: vFlip !== !!res.frame.vFlip,
    alpha,
    scaleX,
    scaleY,
    rotDeg,
  };
}
