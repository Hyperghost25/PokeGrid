import type { BattleVisualEvent, WeatherKind } from '../core/battleEvents.ts';
import type { BattleSoundEngine, SoundEffectId } from '../audio/soundEngine.ts';
import { getSpriteUrl } from '../data/database.ts';
import type {
  AnimSpriteTemplate,
  CompiledAnimStep,
  CompiledBattleAnim,
  FireRedDatabase,
  MonInstance,
  MonMoveSlot,
  MoveAnimArchetype,
} from '../data/fireredTypes.ts';
import type { Scheduler } from './animationQueue.ts';
import {
  type BattleArenaLayout,
  computeGbaFrameRect,
  DEFAULT_ARENA_LAYOUT,
  evaluateSpawnedSprite,
  type ScheduledSpriteSpawn,
} from './battleAnimRunner.ts';
import { BattleTimelinePlayer, ballBounceHeight, ballWobbleAngleDeg } from './battleTimeline.ts';
import { battleHpBarClass, hpPercent } from './hudFormat.ts';
import { battleBottomHtml, moveInfoHtml, type PvpBottomView } from './hudTemplates.ts';

export interface BattleUiCallbacks {
  onCommand: (cmd: 'fight' | 'bag' | 'party' | 'run' | 'back') => void;
  onMoveClick: (idx: number) => void;
  onMoveHover: (idx: number) => void;
  onPvpSwitchClick?: (partyIdx: number) => void;
  onPvpModeChange?: (mode: 'moves' | 'switch') => void;
  onPvpForfeitRequest?: () => void;
  onPvpForfeitConfirm?: () => void;
  onPvpForfeitCancel?: () => void;
}

const ARCHETYPE_SFX: Record<MoveAnimArchetype, SoundEffectId> = {
  lunge: 'move_impact',
  impact: 'move_impact',
  slash: 'move_slash',
  bite: 'move_slash',
  beam: 'move_beam',
  projectile: 'move_projectile',
  wave: 'move_wave',
  pillar: 'move_pillar',
  orbit: 'move_orbit',
  drain: 'move_orbit',
  screen: 'stat_up',
};

function mapSeToSfx(se: string | undefined, archetype?: MoveAnimArchetype): SoundEffectId {
  if (se) {
    if (se.includes('THUNDER') || se.includes('SHOCK') || se.includes('SPARK')) return 'move_pillar';
    if (se.includes('FLAME') || se.includes('EMBER') || se.includes('FIRE') || se.includes('EXPLOSION')) return 'move_pillar';
    if (se.includes('BEAM') || se.includes('HYPER') || se.includes('PSY')) return 'move_beam';
    if (se.includes('SCRATCH') || se.includes('CUT') || se.includes('SLASH') || se.includes('BITE')) return 'move_slash';
    if (se.includes('SURF') || se.includes('EARTHQUAKE') || se.includes('GUST') || se.includes('ICY')) return 'move_wave';
    if (se.includes('BUBBLE') || se.includes('SWIFT') || se.includes('ROCK') || se.includes('THROW')) return 'move_projectile';
    if (se.includes('ABSORB') || se.includes('RECOVER') || se.includes('CONFUSE') || se.includes('POISON_POWDER')) return 'move_orbit';
    if (se.includes('STAT')) return 'stat_up';
  }
  return archetype ? ARCHETYPE_SFX[archetype] ?? 'move_impact' : 'move_impact';
}

/**
 * Persistent FireRed battle stage renderer + 60-FPS Scripted In-Game Sprite Engine.
 * Never destroys DOM nodes mid-turn; executes BattleVisualEvent[] sequentially using
 * extracted pokefirered sprite sheets, OAM frames, and battle backgrounds.
 */
export class BattleStageRenderer {
  private readonly root: HTMLElement;
  private readonly db: FireRedDatabase;
  private readonly sound: BattleSoundEngine;
  private readonly timeline: BattleTimelinePlayer;
  private readonly callbacks: BattleUiCallbacks;
  private readonly imageCache = new Map<string, HTMLImageElement>();

  private arenaEl: HTMLElement | null = null;
  private curtainEl: HTMLElement | null = null;
  private tintEl: HTMLElement | null = null;
  private abilityBannerEl: HTMLElement | null = null;
  private fxCanvas: HTMLCanvasElement | null = null;
  private weatherCanvas: HTMLCanvasElement | null = null;
  private weatherRaf: number | null = null;
  private activeWeather: WeatherKind = 'none';

  private enemyHbEl: HTMLElement | null = null;
  private playerHbEl: HTMLElement | null = null;
  private enemySpriteEl: HTMLImageElement | null = null;
  private playerSpriteEl: HTMLImageElement | null = null;
  private enemyMaskEl: HTMLDivElement | null = null;
  private playerMaskEl: HTMLDivElement | null = null;
  private enemyTrainerEl: HTMLImageElement | null = null;
  private playerTrainerEl: HTMLDivElement | null = null;
  private customPlayerBackUrl: string | undefined = undefined;
  private customEnemyFrontUrl: string | undefined = undefined;
  private bottomWrapEl: HTMLElement | null = null;

  private selectedMoveIdx = 0;

  constructor(
    root: HTMLElement,
    db: FireRedDatabase,
    sound: BattleSoundEngine,
    scheduler: Scheduler | undefined,
    callbacks: BattleUiCallbacks
  ) {
    this.root = root;
    this.db = db;
    this.sound = sound;
    this.timeline = new BattleTimelinePlayer(scheduler);
    this.callbacks = callbacks;
  }

  private preloadImage(src: string): HTMLImageElement {
    const existing = this.imageCache.get(src);
    if (existing) return existing;
    const img = new Image();
    img.src = src;
    this.imageCache.set(src, img);
    return img;
  }

  private async preloadImages(srcs: string[]): Promise<Map<string, HTMLImageElement>> {
    const out = new Map<string, HTMLImageElement>();
    const waiters: Array<Promise<void>> = [];
    for (const src of srcs) {
      const img = this.preloadImage(src);
      out.set(src, img);
      if (!img.complete) {
        waiters.push(
          new Promise<void>((resolve) => {
            const done = () => resolve();
            img.addEventListener('load', done, { once: true });
            img.addEventListener('error', done, { once: true });
            if (typeof window !== 'undefined') window.setTimeout(done, 450);
            else resolve();
          })
        );
      }
    }
    if (waiters.length > 0) await Promise.all(waiters);
    return out;
  }

  public cancelAnimations(): void {
    this.timeline.cancelAll();
    this.stopWeatherLoop();
    this.clearMonMasks();
    this.sound.setLowHpAlert(false);
  }

  public mountStage(
    enemy: MonInstance,
    lead: MonInstance,
    alreadyOwned: boolean,
    terrain: string,
    playerGender: 'boy' | 'girl',
    initialMessage: string,
    customSprites?: { playerBackUrl?: string; enemyFrontUrl?: string }
  ): void {
    this.cancelAnimations();
    this.activeWeather = 'none';
    this.selectedMoveIdx = 0;
    this.customPlayerBackUrl = customSprites?.playerBackUrl;
    this.customEnemyFrontUrl = customSprites?.enemyFrontUrl;

    const eSpecies = this.db.species[enemy.species];
    const pSpecies = this.db.species[lead.species];
    const ePct = hpPercent(enemy);
    const pPct = hpPercent(lead);
    const terrainUrl = `/assets/ui/terrain/${terrain || 'grass'}.png`;

    this.root.innerHTML = `
      <div class="fr-battle-stage v2">
        <div class="fr-battle-arena v2" style="background-image:url('${terrainUrl}')">
          <canvas class="fr-weather-canvas" width="480" height="278" aria-hidden="true"></canvas>
          <div class="fr-battle-tint" aria-hidden="true"></div>
          <canvas class="fr-fx-canvas" width="480" height="278" aria-hidden="true"></canvas>
          <div class="fr-ability-callout" aria-hidden="true"></div>
          <div class="fr-battle-curtain" aria-hidden="true"></div>

          <div class="fr-hb-enemy v2">
            <div class="fr-hb-top">
              <span class="fr-hb-name">${enemy.name}</span>
              <span class="fr-hb-lvl">Lv${enemy.level}</span>
            </div>
            <div class="fr-hb-bar-row">
              <img class="fr-caught-ind" src="/assets/ui/ui_hpstate_caught_ball.png" alt="Caught" style="display:${alreadyOwned ? 'block' : 'none'}" />
              <img class="fr-status-pill" src="/assets/ui/ui_status_${enemy.status === 'ok' ? 'psn' : enemy.status}.png" alt="" style="display:${enemy.status !== 'ok' ? 'block' : 'none'}" />
              <div class="fr-bar-track battle"><div class="fr-bar-fill ${battleHpBarClass(ePct)}" style="width:${ePct}%"></div></div>
            </div>
          </div>

          <div class="fr-mon-enemy-spot">
            <img class="fr-grass-pad-img enemy" src="/assets/ui/v2/ui_battle_pad_enemy.png" alt="" />
            <img class="fr-mon-sprite" src="${getSpriteUrl(enemy.species, 'front', enemy.isShiny)}" style="--sprite-offset-y:${eSpecies?.frontYOffset ?? 0}px;--sprite-elevation:${eSpecies?.elevation ?? 0}px" alt="${enemy.name}" />
            <div class="fr-mon-mask-fx" style="--sprite-offset-y:${eSpecies?.frontYOffset ?? 0}px;--sprite-elevation:${eSpecies?.elevation ?? 0}px" aria-hidden="true"></div>
            <img class="fr-trainer-enemy-sprite" src="" alt="" style="display:none" />
          </div>

          <div class="fr-mon-player-spot">
            <img class="fr-grass-pad-img player" src="/assets/ui/v2/ui_battle_pad_player.png" alt="" />
            <img class="fr-mon-sprite" src="${getSpriteUrl(lead.species, 'back', lead.isShiny)}" style="--sprite-offset-y:${pSpecies?.backYOffset ?? 0}px;--sprite-elevation:0px" alt="${lead.name}" />
            <div class="fr-mon-mask-fx" style="--sprite-offset-y:${pSpecies?.backYOffset ?? 0}px;--sprite-elevation:0px" aria-hidden="true"></div>
            <div class="fr-trainer-player-sprite" style="display:none;background-image:url('${
              this.customPlayerBackUrl ??
              `/assets/ui/trainers/${playerGender === 'girl' ? 'leaf' : 'red'}_back_sheet.png`
            }')${
              this.customPlayerBackUrl
                ? ';background-size:64px 64px;background-position:center bottom;image-rendering:pixelated'
                : ''
            }"></div>
          </div>

          <div class="fr-hb-player v2">
            <div class="fr-hb-top">
              <span class="fr-hb-name">${lead.name}</span>
              <span class="fr-hb-lvl">Lv${lead.level}</span>
            </div>
            <div class="fr-hb-bar-row">
              <img class="fr-status-pill" src="/assets/ui/ui_status_${lead.status === 'ok' ? 'psn' : lead.status}.png" alt="" style="display:${lead.status !== 'ok' ? 'block' : 'none'}" />
              <div class="fr-bar-track battle"><div class="fr-bar-fill ${battleHpBarClass(pPct)}" style="width:${pPct}%"></div></div>
            </div>
            <div class="fr-hb-hp-line">${lead.hp}/${lead.maxHp}</div>
            <div class="fr-hb-exp-wrap"><div class="fr-hb-exp-fill" style="width:0%"></div></div>
          </div>
        </div>
        <div class="fr-battle-bottom-wrap">
          ${battleBottomHtml({
            mode: 'busy',
            message: initialMessage,
            moves: lead.moves,
            selectedMoveIdx: 0,
            leadName: lead.name,
          })}
        </div>
      </div>
    `;

    this.arenaEl = this.root.querySelector('.fr-battle-arena');
    this.curtainEl = this.root.querySelector('.fr-battle-curtain');
    this.tintEl = this.root.querySelector('.fr-battle-tint');
    this.abilityBannerEl = this.root.querySelector('.fr-ability-callout');
    this.fxCanvas = this.root.querySelector('.fr-fx-canvas');
    this.weatherCanvas = this.root.querySelector('.fr-weather-canvas');
    this.enemyHbEl = this.root.querySelector('.fr-hb-enemy');
    this.playerHbEl = this.root.querySelector('.fr-hb-player');
    this.enemySpriteEl = this.root.querySelector('.fr-mon-enemy-spot .fr-mon-sprite');
    this.playerSpriteEl = this.root.querySelector('.fr-mon-player-spot .fr-mon-sprite');
    this.enemyMaskEl = this.root.querySelector('.fr-mon-enemy-spot .fr-mon-mask-fx');
    this.playerMaskEl = this.root.querySelector('.fr-mon-player-spot .fr-mon-mask-fx');
    this.enemyTrainerEl = this.root.querySelector('.fr-trainer-enemy-sprite');
    this.playerTrainerEl = this.root.querySelector('.fr-trainer-player-sprite');
    this.bottomWrapEl = this.root.querySelector('.fr-battle-bottom-wrap');

    this.preloadImage(`/assets/ui/trainers/${playerGender === 'girl' ? 'leaf' : 'red'}_back_sheet.png`);
  }

  public updateBottomPanel(
    mode: 'root' | 'fight' | 'busy',
    message: string,
    moves: MonMoveSlot[],
    leadName: string,
    selectedMoveIdx = this.selectedMoveIdx,
    pvp?: PvpBottomView
  ): void {
    this.selectedMoveIdx = selectedMoveIdx;
    if (!this.bottomWrapEl) return;
    this.bottomWrapEl.innerHTML = battleBottomHtml({
      mode,
      message,
      moves,
      selectedMoveIdx,
      leadName,
      pvp,
    });

    this.bottomWrapEl.querySelectorAll<HTMLButtonElement>('[data-cmd]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const cmd = btn.dataset.cmd as 'fight' | 'bag' | 'party' | 'run' | 'back';
        this.sound.playSfx(cmd === 'back' ? 'ui_cancel' : 'ui_confirm');
        this.callbacks.onCommand(cmd);
      });
    });

    this.bottomWrapEl.querySelectorAll<HTMLButtonElement>('[data-move]').forEach((btn) => {
      const idx = Number(btn.dataset.move);
      btn.addEventListener('mouseenter', () => {
        if (this.selectedMoveIdx !== idx) {
          this.selectedMoveIdx = idx;
          this.callbacks.onMoveHover(idx);
          const infoEl = this.bottomWrapEl?.querySelector('.fr-battle-move-info');
          const mv = moves[idx];
          if (infoEl && mv) infoEl.innerHTML = moveInfoHtml(mv);
          this.sound.playSfx('ui_cursor', { volume: 0.1 });
        }
      });
      btn.addEventListener('click', () => {
        this.sound.playSfx('ui_confirm');
        this.callbacks.onMoveClick(idx);
      });
    });

    this.bottomWrapEl.querySelectorAll<HTMLButtonElement>('[data-pvp-switch]').forEach((btn) => {
      const idx = Number(btn.dataset.pvpSwitch);
      btn.addEventListener('click', () => {
        this.sound.playSfx('ui_confirm');
        this.callbacks.onPvpSwitchClick?.(idx);
      });
    });

    this.bottomWrapEl.querySelectorAll<HTMLButtonElement>('[data-pvp-mode]').forEach((btn) => {
      const nextMode = btn.dataset.pvpMode as 'moves' | 'switch';
      btn.addEventListener('click', () => {
        this.sound.playSfx('ui_cursor');
        this.callbacks.onPvpModeChange?.(nextMode);
      });
    });

    this.bottomWrapEl.querySelector('[data-pvp-forfeit-req]')?.addEventListener('click', () => {
      this.sound.playSfx('ui_cancel');
      this.callbacks.onPvpForfeitRequest?.();
    });
    this.bottomWrapEl.querySelector('[data-pvp-forfeit-confirm]')?.addEventListener('click', () => {
      this.sound.playSfx('ui_confirm');
      this.callbacks.onPvpForfeitConfirm?.();
    });
    this.bottomWrapEl.querySelector('[data-pvp-forfeit-cancel]')?.addEventListener('click', () => {
      this.sound.playSfx('ui_cancel');
      this.callbacks.onPvpForfeitCancel?.();
    });
  }

  public updatePvpCountdown(sec: number): void {
    const el = this.bottomWrapEl?.querySelector('.pg-pvp-timer');
    if (el) el.textContent = `${Math.max(0, Math.ceil(sec))}s`;
  }

  public setMessage(text: string): void {
    const msgEl = this.bottomWrapEl?.querySelector('.fr-battle-msg');
    if (msgEl) msgEl.textContent = text;
  }

  public syncMonReadout(side: 'player' | 'enemy', mon: MonInstance, alreadyOwned?: boolean): void {
    const hb = side === 'enemy' ? this.enemyHbEl : this.playerHbEl;
    if (!hb) return;
    const nameEl = hb.querySelector('.fr-hb-name');
    const lvlEl = hb.querySelector('.fr-hb-lvl');
    const fill = hb.querySelector<HTMLElement>('.fr-bar-fill');
    const pill = hb.querySelector<HTMLImageElement>('.fr-status-pill');
    if (nameEl) nameEl.textContent = mon.name;
    if (lvlEl) lvlEl.textContent = `Lv${mon.level}`;
    const pct = hpPercent(mon);
    if (fill) {
      fill.style.width = `${pct}%`;
      fill.className = `fr-bar-fill ${battleHpBarClass(pct)}`;
    }
    if (pill) {
      if (mon.status !== 'ok' && mon.status !== 'fnt') {
        pill.src = `/assets/ui/ui_status_${mon.status}.png`;
        pill.style.display = 'block';
      } else {
        pill.style.display = 'none';
      }
    }
    if (side === 'player') {
      const line = hb.querySelector('.fr-hb-hp-line');
      if (line) line.textContent = `${mon.hp}/${mon.maxHp}`;
      this.sound.setLowHpAlert(mon.hp > 0 && pct <= 20);
    } else if (alreadyOwned !== undefined) {
      const ball = hb.querySelector<HTMLElement>('.fr-caught-ind');
      if (ball) ball.style.display = alreadyOwned ? 'block' : 'none';
    }
  }

  public async playSequence(events: ReadonlyArray<BattleVisualEvent>): Promise<void> {
    await this.timeline.playEvents(events, async (ev, ctx) => {
      if (ctx.isCancelled()) return;

      switch (ev.type) {
        case 'transition': {
          if (this.curtainEl) {
            this.curtainEl.className = 'fr-battle-curtain active';
            await ctx.waitFrames(24);
            if (!ctx.isCancelled() && this.curtainEl) {
              this.curtainEl.className = 'fr-battle-curtain';
            }
          }
          break;
        }

        case 'intro': {
          const expFill = this.playerHbEl?.querySelector<HTMLElement>('.fr-hb-exp-fill');
          if (expFill) expFill.style.width = `${ev.playerExpPct}%`;

          if (this.enemyHbEl) this.enemyHbEl.style.transform = 'translateX(-120%)';
          if (this.playerHbEl) this.playerHbEl.style.transform = 'translateX(120%)';

          if (ev.isTrainer && (ev.trainerPic || this.customEnemyFrontUrl) && this.enemyTrainerEl && this.enemySpriteEl) {
            this.enemySpriteEl.style.opacity = '0';
            this.enemyTrainerEl.src =
              this.customEnemyFrontUrl ?? `/assets/ui/trainers/${ev.trainerPic}_front.png`;
            if (this.customEnemyFrontUrl) {
              this.enemyTrainerEl.style.imageRendering = 'pixelated';
            }
            this.enemyTrainerEl.style.display = 'block';
            await ctx.tweenFrames(32, (p) => {
              if (this.enemyTrainerEl) {
                this.enemyTrainerEl.style.transform = `translateX(${-160 * (1 - p)}px)`;
              }
            });
            await ctx.waitFrames(12);
            await ctx.tweenFrames(20, (p) => {
              if (this.enemyTrainerEl) {
                this.enemyTrainerEl.style.transform = `translateX(${140 * p}px)`;
                this.enemyTrainerEl.style.opacity = String(1 - p);
              }
            });
            if (this.enemyTrainerEl) this.enemyTrainerEl.style.display = 'none';
            await this.playBallRelease(ctx, 'enemy', 'poke_ball', ev.enemySpecies, ev.enemyShiny, false);
          } else if (this.enemySpriteEl) {
            await ctx.tweenFrames(36, (p) => {
              if (!this.enemySpriteEl) return;
              const bright = p < 0.8 ? 0.35 : 0.35 + ((p - 0.8) / 0.2) * 0.65;
              this.enemySpriteEl.style.transform = `translateX(${-180 * (1 - p)}px)`;
              this.enemySpriteEl.style.filter = `brightness(${bright})`;
            });
            if (this.enemySpriteEl) this.enemySpriteEl.style.filter = '';
          }

          // Slide in enemy healthbox (23f)
          await ctx.tweenFrames(23, (p) => {
            if (this.enemyHbEl) this.enemyHbEl.style.transform = `translateX(${-120 * (1 - p)}%)`;
          });

          // Player trainer backsprite throw + ball arc + emerge
          if (this.playerSpriteEl && this.playerTrainerEl) {
            this.playerSpriteEl.style.opacity = '0';
            this.playerTrainerEl.style.display = 'block';
            const seq = [0, 1, 2, 3, 4];
            await ctx.tweenFrames(32, (p) => {
              if (!this.playerTrainerEl) return;
              if (!this.customPlayerBackUrl) {
                const frame = seq[Math.min(seq.length - 1, Math.floor(p * seq.length))];
                this.playerTrainerEl.style.backgroundPosition = `0 -${frame * 64}px`;
              }
              this.playerTrainerEl.style.transform = `translateX(${-90 * p}px)`;
              this.playerTrainerEl.style.opacity = String(1 - p * 0.9);
            });
            if (this.playerTrainerEl) this.playerTrainerEl.style.display = 'none';
          }
          await this.playBallRelease(ctx, 'player', 'poke_ball', ev.playerSpecies, ev.playerShiny, true);

          await ctx.tweenFrames(23, (p) => {
            if (this.playerHbEl) this.playerHbEl.style.transform = `translateX(${120 * (1 - p)}%)`;
          });
          this.sound.setLowHpAlert(ev.playerHp > 0 && (ev.playerHp / Math.max(1, ev.playerMaxHp)) * 100 <= 20);
          break;
        }

        case 'message': {
          this.setMessage(ev.text);
          await ctx.waitFrames(ev.pauseFrames ?? 22);
          break;
        }

        case 'cry': {
          void this.sound.playCry(this.db, ev.species, { mode: ev.mode, side: ev.side });
          await ctx.waitFrames(18);
          break;
        }

        case 'ability': {
          if (this.abilityBannerEl) {
            this.abilityBannerEl.textContent = `${ev.monName}'s ${ev.abilityName}`;
            this.abilityBannerEl.classList.add('visible');
            await ctx.waitFrames(34);
            if (!ctx.isCancelled() && this.abilityBannerEl) {
              this.abilityBannerEl.classList.remove('visible');
            }
          }
          break;
        }

        case 'moveAnim': {
          await this.playMoveAnimation(ctx, ev);
          break;
        }

        case 'hit': {
          const sfx: SoundEffectId =
            ev.effectiveness >= 2 ? 'hit_super' : ev.effectiveness < 1 ? 'hit_nve' : 'hit_normal';
          this.sound.playSfx(sfx, { pan: ev.side === 'enemy' ? 0.35 : -0.35 });
          const sprite = ev.side === 'enemy' ? this.enemySpriteEl : this.playerSpriteEl;
          const hb = ev.side === 'enemy' ? this.enemyHbEl : this.playerHbEl;
          // 32-frame 4f cadence blink + 21-frame healthbox Y-shake
          await ctx.tweenFrames(32, (_p, f) => {
            if (sprite) {
              const hidden = Math.floor(f / 4) % 2 === 1;
              sprite.style.opacity = hidden ? '0.18' : '1';
              sprite.style.filter = hidden ? 'brightness(2)' : '';
            }
            if (hb && f < 21) {
              hb.style.transform = `translateY(${f % 2 === 0 ? -2 : 2}px)`;
            } else if (hb) {
              hb.style.transform = '';
            }
          });
          if (sprite) {
            sprite.style.opacity = '1';
            sprite.style.filter = '';
          }
          if (hb) hb.style.transform = '';
          break;
        }

        case 'hpDrain':
        case 'heal': {
          const hb = ev.side === 'enemy' ? this.enemyHbEl : this.playerHbEl;
          const fill = hb?.querySelector<HTMLElement>('.fr-bar-fill');
          const hpLine = ev.side === 'player' ? hb?.querySelector<HTMLElement>('.fr-hb-hp-line') : null;
          const delta = Math.abs(ev.toHp - ev.fromHp);
          const frames = Math.max(12, Math.min(48, delta));
          await ctx.tweenFrames(frames, (p) => {
            const curHp = Math.round(ev.fromHp + (ev.toHp - ev.fromHp) * p);
            const pct = Math.max(0, Math.min(100, Math.round((curHp / Math.max(1, ev.maxHp)) * 100)));
            if (fill) {
              fill.style.width = `${pct}%`;
              fill.className = `fr-bar-fill ${battleHpBarClass(pct)}`;
            }
            if (hpLine) hpLine.textContent = `${curHp}/${ev.maxHp}`;
          });
          if (ev.side === 'player') {
            const finalPct = Math.round((ev.toHp / Math.max(1, ev.maxHp)) * 100);
            this.sound.setLowHpAlert(ev.toHp > 0 && finalPct <= 20);
          }
          break;
        }

        case 'statusAnim': {
          await this.playStatusAnimation(ctx, ev.side, ev.status);
          const hb = ev.side === 'enemy' ? this.enemyHbEl : this.playerHbEl;
          const pill = hb?.querySelector<HTMLImageElement>('.fr-status-pill');
          if (pill && ev.status !== 'confuse') {
            const code = ev.status === 'tox' ? 'psn' : ev.status;
            pill.src = `/assets/ui/ui_status_${code}.png`;
            pill.style.display = 'block';
          }
          break;
        }

        case 'statAnim': {
          this.sound.playSfx(ev.direction === 'up' ? 'stat_up' : 'stat_down');
          await this.playStatShimmer(ctx, ev.side, ev.direction, ev.sharply);
          break;
        }

        case 'weather': {
          this.activeWeather = ev.phase === 'end' ? 'none' : ev.weather;
          if (this.activeWeather === 'none') this.stopWeatherLoop();
          else this.startWeatherLoop();
          await ctx.waitFrames(18);
          break;
        }

        case 'substitute': {
          const sprite = ev.side === 'enemy' ? this.enemySpriteEl : this.playerSpriteEl;
          if (sprite) {
            await ctx.tweenFrames(12, (p) => {
              sprite.style.transform = `translateX(${(ev.side === 'enemy' ? 60 : -60) * p}px)`;
            });
            if (ev.active) {
              sprite.dataset.origSrc = sprite.src;
              sprite.src = '/assets/ui/particles/substitute.png';
            } else if (sprite.dataset.origSrc) {
              sprite.src = sprite.dataset.origSrc;
            }
            await ctx.tweenFrames(12, (p) => {
              sprite.style.transform = `translateX(${(ev.side === 'enemy' ? 60 : -60) * (1 - p)}px)`;
            });
            sprite.style.transform = '';
          }
          break;
        }

        case 'faint': {
          this.sound.playSfx('faint_drop');
          const sprite = ev.side === 'enemy' ? this.enemySpriteEl : this.playerSpriteEl;
          if (ev.side === 'player') this.sound.setLowHpAlert(false);
          if (sprite) {
            await ctx.tweenFrames(18, (p) => {
              sprite.style.transform = `translateY(${Math.round(p * 48)}px)`;
              sprite.style.clipPath = `inset(0 0 ${Math.round(p * 100)}% 0)`;
              sprite.style.opacity = String(1 - p * 0.4);
            });
            sprite.style.opacity = '0';
          }
          break;
        }

        case 'expFill': {
          const expFill = this.playerHbEl?.querySelector<HTMLElement>('.fr-hb-exp-fill');
          const frames = Math.max(16, Math.round((Math.abs(ev.toPct - ev.fromPct) / 100) * 64));
          this.sound.playSfx('exp_tick');
          await ctx.tweenFrames(frames, (p) => {
            if (expFill) expFill.style.width = `${ev.fromPct + (ev.toPct - ev.fromPct) * p}%`;
          });
          if (ev.leveledTo) {
            this.sound.playSfx('level_up');
            if (this.playerHbEl) {
              this.playerHbEl.classList.add('fr-hb-levelup-flash');
              const lvlEl = this.playerHbEl.querySelector('.fr-hb-lvl');
              if (lvlEl) lvlEl.textContent = `Lv${ev.leveledTo}`;
              if (ev.newHp !== undefined && ev.newMaxHp !== undefined) {
                const hpLine = this.playerHbEl.querySelector('.fr-hb-hp-line');
                if (hpLine) hpLine.textContent = `${ev.newHp}/${ev.newMaxHp}`;
              }
              await ctx.waitFrames(24);
              this.playerHbEl.classList.remove('fr-hb-levelup-flash');
            }
            if (expFill) expFill.style.width = '0%';
          }
          break;
        }

        case 'ballThrow': {
          await this.playCaptureSequence(ctx, ev.ballSlug, ev.shakes, ev.caught, ev.species);
          break;
        }

        case 'switchOut': {
          const sprite = ev.side === 'enemy' ? this.enemySpriteEl : this.playerSpriteEl;
          if (sprite) {
            await ctx.tweenFrames(12, (p) => {
              sprite.style.transform = `scale(${1 - p * 0.85})`;
              sprite.style.filter = `brightness(${1 + p * 1.5})`;
              sprite.style.opacity = String(1 - p);
            });
            sprite.style.filter = '';
          }
          break;
        }

        case 'switchIn': {
          const sp = this.db.species[ev.species];
          const sprite = ev.side === 'enemy' ? this.enemySpriteEl : this.playerSpriteEl;
          const maskEl = ev.side === 'enemy' ? this.enemyMaskEl : this.playerMaskEl;
          if (sprite) {
            sprite.style.clipPath = '';
            sprite.src = getSpriteUrl(ev.species, ev.side === 'enemy' ? 'front' : 'back', ev.isShiny);
            const offY = `${(ev.side === 'enemy' ? sp?.frontYOffset : sp?.backYOffset) ?? 0}px`;
            const elev = `${ev.side === 'enemy' ? sp?.elevation ?? 0 : 0}px`;
            sprite.style.setProperty('--sprite-offset-y', offY);
            sprite.style.setProperty('--sprite-elevation', elev);
            if (maskEl) {
              maskEl.style.setProperty('--sprite-offset-y', offY);
              maskEl.style.setProperty('--sprite-elevation', elev);
            }
          }
          this.syncMonReadout(ev.side, {
            species: ev.species,
            name: ev.name,
            level: ev.level,
            hp: ev.hp,
            maxHp: ev.maxHp,
            status: ev.status,
          } as MonInstance);
          await this.playBallRelease(ctx, ev.side, 'poke_ball', ev.species, ev.isShiny, ev.side === 'player');
          break;
        }
      }
    });
  }

  private async playBallRelease(
    ctx: { waitFrames: (n: number) => Promise<void>; tweenFrames: (n: number, fn: (p: number, f: number) => void) => Promise<void> },
    side: 'player' | 'enemy',
    ballSlug: string,
    _species: string,
    _shiny: boolean,
    withArc: boolean
  ): Promise<void> {
    const ballSrc = `/assets/ui/balls/${ballSlug}_sheet.png`;
    const sparkleSrc = '/assets/ui/particles/sparkle_1.png';
    await this.preloadImages([ballSrc, sparkleSrc]);
    const ballImg = this.preloadImage(ballSrc);
    const sparkleImg = this.preloadImage(sparkleSrc);
    const sprite = side === 'enemy' ? this.enemySpriteEl : this.playerSpriteEl;
    const layout = this.measureArenaLayout();
    const tx = side === 'enemy' ? layout.enemy.x : layout.player.x;
    const ty = side === 'enemy' ? layout.enemy.y : layout.player.y;

    if (withArc) {
      this.sound.playSfx('ball_throw');
      await ctx.tweenFrames(24, (p) => {
        const x = 48 + (tx - 48) * p;
        const y = 210 + (ty - 210) * p - Math.sin(p * Math.PI) * 58;
        this.drawCanvas((c) => {
          this.drawBallSprite(c, ballImg, x, y, 0, p * 720, 2.2);
        });
      });
    }

    this.sound.playSfx('ball_open');
    await ctx.tweenFrames(16, (p, f) => {
      this.drawCanvas((c) => {
        this.drawBallSprite(c, ballImg, tx, ty, 2, 0, 2.2);
        const tile = (Math.floor(f / 3) % 4) * 16;
        for (let i = 0; i < 6; i++) {
          const ang = (i / 6) * Math.PI * 2 + p * 1.4;
          const r = p * 38;
          this.drawSheetTile(c, sparkleImg, tile, 32, 32, tx + Math.cos(ang) * r, ty + Math.sin(ang) * r, 1.1, 1 - p);
        }
      });
      if (sprite) {
        const sc = 0.2 + p * 0.8;
        sprite.style.opacity = String(p);
        sprite.style.transform = `scale(${sc})`;
        sprite.style.filter = `brightness(${2 - p})`;
      }
    });
    this.clearCanvas();
    if (sprite) {
      sprite.style.opacity = '1';
      sprite.style.transform = '';
      sprite.style.filter = '';
    }
  }

  private async playCaptureSequence(
    ctx: { waitFrames: (n: number) => Promise<void>; tweenFrames: (n: number, fn: (p: number, f: number) => void) => Promise<void> },
    ballSlug: string,
    shakes: number,
    caught: boolean,
    species: string
  ): Promise<void> {
    const ballSrc = `/assets/ui/balls/${ballSlug}_sheet.png`;
    const starsSrc = '/assets/ui/particles/gold_stars.png';
    const sparkleSrc = '/assets/ui/particles/sparkle_1.png';
    await this.preloadImages([ballSrc, starsSrc, sparkleSrc]);
    const ballImg = this.preloadImage(ballSrc);
    const starsImg = this.preloadImage(starsSrc);
    const sparkleImg = this.preloadImage(sparkleSrc);
    const enemySprite = this.enemySpriteEl;
    const layout = this.measureArenaLayout();
    const sx = layout.player.x;
    const sy = layout.player.y;
    const tx = layout.enemy.x;
    const tyTop = layout.enemy.y - 14;
    const tyFloor = layout.enemy.y + 24;

    // 1. Throw arc (34f)
    this.sound.playSfx('ball_throw');
    await ctx.tweenFrames(34, (p) => {
      const x = sx + (tx - sx) * p;
      const y = sy + (tyTop - sy) * p - Math.sin(p * Math.PI) * 74;
      this.drawCanvas((c) => {
        this.drawBallSprite(c, ballImg, x, y, 0, p * 900, 2.4);
      });
    });

    // 2. Open + flash + enemy shrink into ball (28f)
    this.sound.playSfx('ball_open');
    await ctx.tweenFrames(28, (p, f) => {
      this.drawCanvas((c) => {
        this.drawBallSprite(c, ballImg, tx, tyTop, p < 0.7 ? 2 : 1, 0, 2.4);
        const tile = (Math.floor(f / 3) % 4) * 16;
        if (p < 0.7) {
          this.drawSheetTile(c, sparkleImg, tile, 32, 32, tx, tyTop + 8, 1.9, 1 - p);
        }
      });
      if (enemySprite) {
        const sc = Math.max(0.06, 1 - p * 0.94);
        enemySprite.style.transform = `translateY(${-20 * p}px) scale(${sc})`;
        enemySprite.style.filter = `brightness(${1 + p * 2})`;
        enemySprite.style.opacity = String(1 - p);
      }
    });
    if (enemySprite) enemySprite.style.opacity = '0';

    // 3. Drop + 4 damped bounces (40, 30, 20, 10 px)
    let prevBounceSeg = -1;
    await ctx.tweenFrames(48, (p) => {
      const seg = Math.floor(p * 4);
      if (seg !== prevBounceSeg && p > 0.05) {
        prevBounceSeg = seg;
        this.sound.playSfx('ball_bounce', { pan: 0.35 });
      }
      const h = ballBounceHeight(p);
      const y = tyFloor - h;
      this.drawCanvas((c) => {
        this.drawBallSprite(c, ballImg, tx, y, 0, 0, 2.4);
      });
    });

    // 4. 0..3 wobbles
    for (let s = 0; s < shakes; s++) {
      await ctx.waitFrames(24);
      this.sound.playSfx('ball_shake', { pan: 0.35 });
      await ctx.tweenFrames(28, (_p, f) => {
        const deg = ballWobbleAngleDeg(f);
        this.drawCanvas((c) => {
          this.drawBallSprite(c, ballImg, tx + (deg > 0 ? 3 : -2), tyFloor, 0, deg, 2.4);
        });
      });
    }

    await ctx.waitFrames(22);

    if (caught) {
      this.sound.playSfx('ball_click', { pan: 0.35 });
      await ctx.tweenFrames(36, (p, f) => {
        this.drawCanvas((c) => {
          c.save();
          c.filter = 'brightness(0.75)';
          this.drawBallSprite(c, ballImg, tx, tyFloor, 0, 0, 2.4);
          c.restore();
          const starOffsets = [
            [-26, -24],
            [0, -34],
            [26, -24],
          ];
          const tile = Math.floor(f / 6) % 2 === 0 ? 0 : 1;
          for (const [ox, oy] of starOffsets) {
            const sxPos = tx + ox * p * 1.4;
            const syPos = tyFloor + oy * Math.sin(p * Math.PI);
            this.drawSheetTile(c, starsImg, tile, 8, 8, sxPos, syPos, 2.0, 1 - p * 0.4);
          }
        });
      });
      this.sound.playSfx('caught_fanfare');
      await ctx.waitFrames(45);
      this.clearCanvas();
    } else {
      this.sound.playSfx('ball_open');
      await ctx.tweenFrames(16, (p, f) => {
        this.drawCanvas((c) => {
          this.drawBallSprite(c, ballImg, tx, tyFloor, 2, 0, 2.4);
          const tile = (Math.floor(f / 3) % 4) * 16;
          for (let i = 0; i < 6; i++) {
            const a = (i / 6) * Math.PI * 2;
            this.drawSheetTile(c, sparkleImg, tile, 32, 32, tx + Math.cos(a) * p * 40, tyFloor + Math.sin(a) * p * 40, 1.0, 1 - p);
          }
        });
        if (enemySprite) {
          enemySprite.style.opacity = String(p);
          enemySprite.style.transform = `scale(${0.2 + p * 0.8})`;
          enemySprite.style.filter = `brightness(${2 - p})`;
        }
      });
      this.clearCanvas();
      if (enemySprite) {
        enemySprite.style.opacity = '1';
        enemySprite.style.transform = '';
        enemySprite.style.filter = '';
      }
      void this.sound.playCry(this.db, species, { mode: 'normal', side: 'enemy' });
      await ctx.waitFrames(18);
    }
  }

  /** Measure true DOM sprite centers mapped onto 480x278 fxCanvas space. */
  private measureArenaLayout(): BattleArenaLayout {
    if (!this.arenaEl || !this.playerSpriteEl || !this.enemySpriteEl) {
      return DEFAULT_ARENA_LAYOUT;
    }
    const ar = this.arenaEl.getBoundingClientRect();
    if (ar.width <= 0 || ar.height <= 0) return DEFAULT_ARENA_LAYOUT;
    const pr = this.playerSpriteEl.getBoundingClientRect();
    const er = this.enemySpriteEl.getBoundingClientRect();
    const scaleX = 480 / ar.width;
    const scaleY = 278 / ar.height;
    return {
      player: {
        x: (pr.left + pr.width / 2 - ar.left) * scaleX,
        y: (pr.top + pr.height / 2 - ar.top) * scaleY,
      },
      enemy: {
        x: (er.left + er.width / 2 - ar.left) * scaleX,
        y: (er.top + er.height / 2 - ar.top) * scaleY,
      },
      gbaScale: DEFAULT_ARENA_LAYOUT.gbaScale,
    };
  }

  /**
   * Apply a pokefirered OBJWIN mask effect strictly clipped onto a Pokémon's own sprite silhouette.
   */
  private applyMonMask(
    side: 'player' | 'enemy',
    opts: { imageUrl?: string; color?: string; bgPosX?: number; bgPosY?: number; opacity: number; transform?: string }
  ): void {
    const sprite = side === 'enemy' ? this.enemySpriteEl : this.playerSpriteEl;
    const maskEl = side === 'enemy' ? this.enemyMaskEl : this.playerMaskEl;
    if (!sprite || !maskEl || !sprite.src) return;

    const maskVal = `url('${sprite.src}')`;
    maskEl.style.maskImage = maskVal;
    maskEl.style.webkitMaskImage = maskVal;
    maskEl.style.opacity = String(Math.max(0, Math.min(1, opts.opacity)));
    maskEl.style.transform = opts.transform ?? sprite.style.transform ?? '';
    if (opts.imageUrl) {
      maskEl.style.backgroundColor = '';
      maskEl.style.backgroundImage = `url('${opts.imageUrl}')`;
      maskEl.style.backgroundSize = '216px 216px';
      maskEl.style.backgroundRepeat = 'repeat';
      maskEl.style.backgroundPosition = `${opts.bgPosX ?? 0}px ${opts.bgPosY ?? 0}px`;
    } else {
      maskEl.style.backgroundImage = '';
      maskEl.style.backgroundColor = opts.color ?? '#ffffff';
    }
  }

  private clearMonMasks(): void {
    for (const maskEl of [this.enemyMaskEl, this.playerMaskEl]) {
      if (!maskEl) continue;
      maskEl.style.opacity = '0';
      maskEl.style.backgroundImage = '';
      maskEl.style.backgroundColor = '';
      maskEl.style.backgroundPosition = '';
      maskEl.style.transform = '';
    }
  }

  private async playMoveAnimation(
    ctx: { waitFrames: (n: number) => Promise<void>; tweenFrames: (n: number, fn: (p: number, f: number) => void) => Promise<void> },
    ev: Extract<BattleVisualEvent, { type: 'moveAnim' }>
  ): Promise<void> {
    const compiled = this.db.moveAnims?.[String(ev.moveId)];
    if (compiled?.steps && compiled.steps.length > 0) {
      await this.runCompiledScript(
        ctx,
        {
          tags: compiled.tags,
          bgTint: compiled.bgTint,
          durationFrames: compiled.durationFrames ?? ev.durationFrames,
          steps: compiled.steps,
        },
        ev.side,
        ev.archetype
      );
      return;
    }

    // Minimal asset-only fallback for custom/test moves without compiled steps
    const tag = ev.tags[0];
    if (tag) {
      const pMeta = this.db.particles?.[tag];
      const pSrc = `/assets/ui/particles/${tag}.png`;
      await this.preloadImages([pSrc]);
      const pImg = this.preloadImage(pSrc);
      const layout = this.measureArenaLayout();
      const isPlayerAtk = ev.side === 'player';
      const sx = isPlayerAtk ? layout.player.x : layout.enemy.x;
      const sy = isPlayerAtk ? layout.player.y : layout.enemy.y;
      const tx = ev.targetSide ? (isPlayerAtk ? layout.enemy.x : layout.player.x) : sx;
      const ty = ev.targetSide ? (isPlayerAtk ? layout.enemy.y : layout.player.y) : sy;
      this.sound.playSfx(ARCHETYPE_SFX[ev.archetype] ?? 'move_impact', { pan: isPlayerAtk ? -0.2 : 0.2 });
      const frames = Math.max(18, Math.min(36, ev.durationFrames));
      await ctx.tweenFrames(frames, (p, f) => {
        this.drawCanvas((c) => {
          if (pImg.complete && pImg.naturalWidth > 0 && pMeta) {
            const tile = (Math.floor(f / 4) % Math.max(1, pMeta.frames)) * ((pMeta.frameW >> 3) * (pMeta.frameH >> 3));
            const px = ev.archetype === 'projectile' || ev.archetype === 'beam' ? sx + (tx - sx) * p : tx;
            const py = ev.archetype === 'projectile' || ev.archetype === 'beam' ? sy + (ty - sy) * p : ty;
            this.drawSheetTile(c, pImg, tile, pMeta.frameW, pMeta.frameH, px, py, layout.gbaScale, 1);
          }
        });
      });
      this.clearCanvas();
    } else {
      await ctx.waitFrames(18);
    }
  }

  private async runCompiledScript(
    ctx: { waitFrames: (n: number) => Promise<void>; tweenFrames: (n: number, fn: (p: number, f: number) => void) => Promise<void> },
    script: CompiledBattleAnim,
    attackerSide: 'player' | 'enemy',
    archetype?: MoveAnimArchetype
  ): Promise<void> {
    const templates = this.db.spriteTemplates ?? {};
    const spawns: ScheduledSpriteSpawn[] = [];
    const bgUrls = new Set<string>();
    const tagUrls = new Set<string>();

    for (const t of script.tags) tagUrls.add(`/assets/ui/particles/${t}.png`);
    if (script.bgTint && this.db.animBgs?.includes(script.bgTint)) {
      bgUrls.add(`/assets/ui/anim_bgs/${script.bgTint}.png`);
    }

    let instCount = 0;
    for (const st of script.steps) {
      if (st.op === 'sprite' && st.t) {
        const tmpl: AnimSpriteTemplate | undefined = templates[st.t];
        if (tmpl?.tag) {
          tagUrls.add(`/assets/ui/particles/${tmpl.tag}.png`);
          spawns.push({ step: st, template: tmpl, instanceIdx: instCount++, attackerSide });
        }
      } else if (st.op === 'bg' && st.bg && this.db.animBgs?.includes(st.bg)) {
        bgUrls.add(`/assets/ui/anim_bgs/${st.bg}.png`);
      } else if (st.op === 'task') {
        if (st.name === 'AnimTask_CreateRaindrops') tagUrls.add('/assets/ui/particles/rain_drops.png');
        else if (st.name === 'AnimTask_Hail' || st.name === 'AnimTask_Hail2') tagUrls.add('/assets/ui/particles/hail.png');
        else if (st.name === 'AnimTask_FrozenIceCube') tagUrls.add('/assets/ui/particles/ice_cube.png');
        else if (st.name === 'AnimTask_ElectricBolt' || st.name === 'AnimTask_VoltTackleBolt') tagUrls.add('/assets/ui/particles/lightning_2.png');
        else if (st.name === 'AnimTask_CreateSurfWave') bgUrls.add('/assets/ui/anim_bgs/water_opponent.png');
        else if (st.name === 'AnimTask_LoadSandstormBackground') bgUrls.add('/assets/ui/anim_bgs/sandstorm_brew.png');
        else if (st.name === 'AnimTask_MetallicShine') bgUrls.add('/assets/ui/anim_bgs/metal_shine.png');
        else if (st.name === 'AnimTask_MorningSunLightBeam') bgUrls.add('/assets/ui/anim_bgs/light_beam.png');
        else if (st.name === 'AnimTask_CurseStretchingBlackBg') bgUrls.add('/assets/ui/anim_bgs/curse.png');
        else if (st.name === 'AnimTask_DrawFallingWhiteLinesOnAttacker') bgUrls.add('/assets/ui/anim_bgs/cure_bubbles.png');
      }
    }

    const preloaded = await this.preloadImages([...tagUrls, ...bgUrls]);
    const layout = this.measureArenaLayout();
    const isPlayerAtk = attackerSide === 'player';
    const defSide: 'player' | 'enemy' = isPlayerAtk ? 'enemy' : 'player';
    const atkSprite = isPlayerAtk ? this.playerSpriteEl : this.enemySpriteEl;
    const tgtSprite = isPlayerAtk ? this.enemySpriteEl : this.playerSpriteEl;

    const totalFrames = Math.max(22, Math.min(92, script.durationFrames));
    const stepsByFrame = new Map<number, CompiledAnimStep[]>();
    for (const st of script.steps) {
      const f = Math.max(0, Math.min(totalFrames - 1, st.f));
      const arr = stepsByFrame.get(f) ?? [];
      arr.push(st);
      stepsByFrame.set(f, arr);
    }

    let bgImgUrl: string | null = null;
    let slideDx = 0;
    let slideDy = 0;
    let invertUntil = -1;
    let shakeBgUntil = -1;
    let shakeMonTarget: { side: 'attacker' | 'target'; until: number; dx: number; dy: number } | null = null;
    let scaleMonTarget: { side: 'attacker' | 'target'; until: number; start: number } | null = null;
    let lungeTarget: { side: 'attacker' | 'target'; until: number; start: number } | null = null;
    let bgBlend: { col: string; until: number } | null = null;
    let monBlend: { side: 'player' | 'enemy'; col?: string; maskUrl?: string; until: number; start: number; scrollY?: number } | null = null;
    let surfUntil = -1;
    let rainTaskStart = -1;
    let hailTaskStart = -1;
    let iceCubeStart = -1;
    let playedAnySound = false;
    let lastProcessedFrame = -1;

    await ctx.tweenFrames(totalFrames, (_p, f) => {
      for (let cf = lastProcessedFrame + 1; cf <= f; cf++) {
        const list = stepsByFrame.get(cf);
        if (!list) continue;
        for (const st of list) {
          if (st.op === 'bg' && st.bg && this.db.animBgs?.includes(st.bg)) {
            bgImgUrl = `/assets/ui/anim_bgs/${st.bg}.png`;
          } else if (st.op === 'restoreBg') {
            bgImgUrl = null;
            slideDx = 0;
            slideDy = 0;
          } else if (st.op === 'slideBg') {
            slideDx = Math.sign(st.dx ?? -1) * 4;
            slideDy = Math.sign(st.dy ?? 0) * 3;
          } else if (st.op === 'invert') {
            invertUntil = cf + (st.dur ?? 5);
          } else if (st.op === 'blend') {
            const scope = st.scope ?? 'bg';
            if (scope === 'attacker' || scope === 'target') {
              const whoSide = scope === 'attacker' ? attackerSide : defSide;
              monBlend = { side: whoSide, col: st.col ?? '#ef4444', until: cf + (st.dur ?? 16), start: cf };
            } else {
              bgBlend = { col: st.col ?? '#000000', until: cf + (st.dur ?? 14) };
            }
          } else if (st.op === 'shakeBg') {
            shakeBgUntil = cf + (st.dur ?? 24);
          } else if (st.op === 'shakeMon') {
            shakeMonTarget = { side: st.who ?? 'target', until: cf + (st.dur ?? 16), dx: st.dx ?? 3, dy: st.dy ?? 0 };
          } else if (st.op === 'scaleMon' || st.op === 'swayMon') {
            scaleMonTarget = { side: st.who ?? 'target', until: cf + (st.dur ?? 18), start: cf };
          } else if (st.op === 'lunge' || st.op === 'dip') {
            lungeTarget = { side: st.who ?? 'attacker', until: cf + 16, start: cf };
          } else if (st.op === 'se') {
            const pan = st.pan === 'target' ? (isPlayerAtk ? 0.3 : -0.3) : st.pan === 'attacker' ? (isPlayerAtk ? -0.3 : 0.3) : 0;
            this.sound.playSfx(mapSeToSfx(st.se, archetype), { pan });
            playedAnySound = true;
          } else if (st.op === 'task') {
            if (st.name === 'AnimTask_CreateRaindrops') rainTaskStart = cf;
            else if (st.name === 'AnimTask_Hail' || st.name === 'AnimTask_Hail2') hailTaskStart = cf;
            else if (st.name === 'AnimTask_FrozenIceCube') iceCubeStart = cf;
            else if (st.name === 'AnimTask_MetallicShine') {
              monBlend = { side: attackerSide, maskUrl: '/assets/ui/anim_bgs/metal_shine.png', until: cf + 26, start: cf, scrollY: -4 };
            } else if (st.name === 'AnimTask_MorningSunLightBeam') {
              monBlend = { side: attackerSide, maskUrl: '/assets/ui/anim_bgs/light_beam.png', until: cf + 28, start: cf, scrollY: 3 };
            } else if (st.name === 'AnimTask_CurseStretchingBlackBg') {
              monBlend = { side: attackerSide, maskUrl: '/assets/ui/anim_bgs/curse.png', until: cf + 26, start: cf, scrollY: -3 };
            } else if (st.name === 'AnimTask_DrawFallingWhiteLinesOnAttacker') {
              monBlend = { side: attackerSide, maskUrl: '/assets/ui/anim_bgs/cure_bubbles.png', until: cf + 26, start: cf, scrollY: 3 };
            } else if (st.name === 'AnimTask_CreateSurfWave') {
              bgImgUrl = '/assets/ui/anim_bgs/water_opponent.png';
              surfUntil = cf + 42;
            } else if (st.name === 'AnimTask_LoadSandstormBackground') {
              bgImgUrl = '/assets/ui/anim_bgs/sandstorm_brew.png';
              slideDx = 5;
            } else if (st.name === 'AnimTask_ElectricBolt' || st.name === 'AnimTask_VoltTackleBolt') {
              const boltImg = preloaded.get('/assets/ui/particles/lightning_2.png');
              if (boltImg) {
                spawns.push({
                  step: { f: cf, op: 'sprite', who: 'target', args: st.args ?? [0, -24] },
                  template: {
                    tag: 'lightning_2',
                    fw: 32,
                    fh: 32,
                    cb: 'AnimLightning',
                    anims: [{ frames: [{ tile: 0, dur: 5 }, { tile: 16, dur: 5 }, { tile: 32, dur: 5 }, { tile: 48, dur: 5 }], loop: false }],
                  },
                  instanceIdx: instCount++,
                  attackerSide,
                });
              }
            }
          }
        }
      }
      lastProcessedFrame = f;

      if (f === 0 && !playedAnySound) {
        this.sound.playSfx(ARCHETYPE_SFX[archetype ?? 'impact'] ?? 'move_impact', { pan: isPlayerAtk ? -0.2 : 0.2 });
        playedAnySound = true;
      }

      if (this.tintEl) {
        if (bgImgUrl) {
          this.tintEl.className = 'fr-battle-tint';
          this.tintEl.style.opacity = f <= surfUntil ? '0.78' : '0.92';
          this.tintEl.style.backgroundColor = '';
          this.tintEl.style.backgroundImage = `url('${bgImgUrl}')`;
          this.tintEl.style.backgroundSize = '480px 320px';
          this.tintEl.style.backgroundRepeat = 'repeat';
          this.tintEl.style.imageRendering = 'pixelated';
          const sxPos = Math.round(f * slideDx);
          const syPos = f <= surfUntil ? Math.round(-f * 4) : Math.round(f * slideDy);
          this.tintEl.style.backgroundPosition = `${sxPos}px ${syPos}px`;
        } else if (bgBlend && f <= bgBlend.until) {
          this.tintEl.className = 'fr-battle-tint';
          this.tintEl.style.backgroundImage = '';
          this.tintEl.style.backgroundColor = bgBlend.col;
          this.tintEl.style.opacity = '0.45';
        } else {
          this.tintEl.className = 'fr-battle-tint';
          this.tintEl.style.backgroundImage = '';
          this.tintEl.style.backgroundColor = '';
          this.tintEl.style.opacity = '0';
        }
      }

      if (this.arenaEl) {
        this.arenaEl.style.filter = f <= invertUntil ? 'invert(1) contrast(1.25)' : '';
        if (f <= shakeBgUntil) {
          this.arenaEl.style.transform = `translate(${f % 2 === 0 ? 5 : -5}px, ${f % 3 === 0 ? 3 : -3}px)`;
        } else {
          this.arenaEl.style.transform = '';
        }
      }

      if (atkSprite) {
        let tf = '';
        if (lungeTarget && lungeTarget.side === 'attacker' && f <= lungeTarget.until) {
          const lp = (f - lungeTarget.start) / Math.max(1, lungeTarget.until - lungeTarget.start);
          tf += `translateX(${Math.sin(lp * Math.PI) * 28 * (isPlayerAtk ? 1 : -1)}px) `;
        }
        if (shakeMonTarget && shakeMonTarget.side === 'attacker' && f <= shakeMonTarget.until) {
          const sign = f % 2 === 0 ? 1 : -1;
          tf += `translate(${sign * shakeMonTarget.dx * 2}px, ${sign * shakeMonTarget.dy * 2}px) `;
        }
        if (scaleMonTarget && scaleMonTarget.side === 'attacker' && f <= scaleMonTarget.until) {
          const sp = (f - scaleMonTarget.start) / Math.max(1, scaleMonTarget.until - scaleMonTarget.start);
          tf += `scale(${1 + Math.sin(sp * Math.PI) * 0.2}) `;
        }
        atkSprite.style.transform = tf.trim();
      }
      if (tgtSprite) {
        let tf = '';
        if (shakeMonTarget && shakeMonTarget.side === 'target' && f <= shakeMonTarget.until) {
          const sign = f % 2 === 0 ? 1 : -1;
          tf += `translate(${sign * shakeMonTarget.dx * 2}px, ${sign * shakeMonTarget.dy * 2}px) `;
        }
        if (scaleMonTarget && scaleMonTarget.side === 'target' && f <= scaleMonTarget.until) {
          const sp = (f - scaleMonTarget.start) / Math.max(1, scaleMonTarget.until - scaleMonTarget.start);
          tf += `scale(${1 + Math.sin(sp * Math.PI) * 0.2}) `;
        }
        tgtSprite.style.transform = tf.trim();
      }

      // Render Pokémon-masked tint / metallic / beam / cure effects strictly inside silhouette
      if (monBlend && f <= monBlend.until) {
        const bp = (f - monBlend.start) / Math.max(1, monBlend.until - monBlend.start);
        this.applyMonMask(monBlend.side, {
          imageUrl: monBlend.maskUrl,
          color: monBlend.col,
          bgPosY: Math.round((f - monBlend.start) * (monBlend.scrollY ?? 0)),
          opacity: Math.sin(bp * Math.PI) * (monBlend.maskUrl ? 0.85 : 0.6),
        });
      } else {
        this.clearMonMasks();
      }

      this.drawCanvas((c) => {
        for (const sp of spawns) {
          const evald = evaluateSpawnedSprite(sp, f, layout);
          if (!evald) continue;
          const img = preloaded.get(`/assets/ui/particles/${evald.tag}.png`);
          if (!img || !img.complete || img.naturalWidth === 0) continue;
          this.drawSheetTile(
            c,
            img,
            evald.tile,
            evald.fw,
            evald.fh,
            evald.x,
            evald.y,
            layout.gbaScale,
            evald.alpha,
            evald.hFlip,
            evald.vFlip,
            evald.rotDeg,
            evald.scaleX,
            evald.scaleY
          );
        }

        if (rainTaskStart >= 0 && f >= rainTaskStart) {
          const dropImg = preloaded.get('/assets/ui/particles/rain_drops.png');
          if (dropImg && dropImg.complete && dropImg.naturalWidth > 0) {
            const tile = Math.floor(f / 4) % 2 === 0 ? 0 : 4;
            for (let i = 0; i < 12; i++) {
              const rx = ((i * 47 + f * 3) % 500) - 10;
              const ry = ((i * 31 + f * 8) % 300) - 10;
              this.drawSheetTile(c, dropImg, tile, 16, 16, rx, ry, 1.5, 0.9);
            }
          }
        }
        if (hailTaskStart >= 0 && f >= hailTaskStart) {
          const hailImg = preloaded.get('/assets/ui/particles/hail.png');
          if (hailImg && hailImg.complete && hailImg.naturalWidth > 0) {
            for (let i = 0; i < 10; i++) {
              const hx = ((i * 53 + f * 3) % 500) - 10;
              const hy = ((i * 37 + f * 7) % 300) - 10;
              this.drawSheetTile(c, hailImg, (i % 3) * 4, 16, 16, hx, hy, 1.4, 0.95);
            }
          }
        }
        if (iceCubeStart >= 0 && f >= iceCubeStart) {
          const iceImg = preloaded.get('/assets/ui/particles/ice_cube.png');
          if (iceImg && iceImg.complete && iceImg.naturalWidth > 0) {
            const anchor = isPlayerAtk ? layout.enemy : layout.player;
            const age = f - iceCubeStart;
            const a = age < 8 ? age / 8 : age > 22 ? Math.max(0, 1 - (age - 22) / 8) : 0.78;
            this.drawSheetTile(c, iceImg, 0, 64, 64, anchor.x, anchor.y, 1.65, a);
          }
        }
      });
    });

    this.clearCanvas();
    this.clearMonMasks();
    if (atkSprite) atkSprite.style.transform = '';
    if (tgtSprite) tgtSprite.style.transform = '';
    if (this.arenaEl) {
      this.arenaEl.style.transform = '';
      this.arenaEl.style.filter = '';
    }
    if (this.tintEl) {
      this.tintEl.className = 'fr-battle-tint';
      this.tintEl.style.backgroundImage = '';
      this.tintEl.style.backgroundColor = '';
      this.tintEl.style.backgroundPosition = '';
      this.tintEl.style.opacity = '';
    }
  }

  private async playStatusAnimation(
    ctx: { waitFrames: (n: number) => Promise<void>; tweenFrames: (n: number, fn: (p: number, f: number) => void) => Promise<void> },
    side: 'player' | 'enemy',
    status: 'brn' | 'psn' | 'tox' | 'par' | 'slp' | 'frz' | 'confuse'
  ): Promise<void> {
    const sfxMap: Record<typeof status, SoundEffectId> = {
      brn: 'status_brn',
      psn: 'status_psn',
      tox: 'status_psn',
      par: 'status_par',
      slp: 'status_slp',
      frz: 'status_frz',
      confuse: 'status_confuse',
    };
    this.sound.playSfx(sfxMap[status], { pan: side === 'enemy' ? 0.35 : -0.35 });

    const compiled = this.db.statusAnims?.[status];
    const layout = this.measureArenaLayout();
    const anchor = side === 'enemy' ? layout.enemy : layout.player;
    const sprite = side === 'enemy' ? this.enemySpriteEl : this.playerSpriteEl;

    if (status === 'psn' || status === 'tox') {
      const bubbleSrc = '/assets/ui/particles/poison_bubble.png';
      await this.preloadImages([bubbleSrc]);
      const bubbleImg = this.preloadImage(bubbleSrc);
      await ctx.tweenFrames(28, (p, f) => {
        const tf = `translateX(${f % 2 === 0 ? 3 : -3}px)`;
        if (sprite) sprite.style.transform = tf;
        this.applyMonMask(side, {
          color: '#a855f7',
          opacity: 0.35 + Math.sin(p * Math.PI * 3) * 0.25,
          transform: tf,
        });
        this.drawCanvas((c) => {
          const tile = (Math.floor(f / 4) % 4) * 4;
          for (let i = 0; i < 4; i++) {
            const x = anchor.x - 24 + i * 16;
            const y = anchor.y + 12 - ((p * 42 + i * 10) % 48);
            this.drawSheetTile(c, bubbleImg, tile, 16, 16, x, y, 1.5, 1 - p * 0.3);
          }
        });
      });
      this.clearCanvas();
      this.clearMonMasks();
      if (sprite) sprite.style.transform = '';
      return;
    }

    if (compiled && compiled.steps.length > 0) {
      const templates = this.db.spriteTemplates ?? {};
      const spawns: ScheduledSpriteSpawn[] = [];
      const urls = new Set<string>();
      for (const t of compiled.tags) urls.add(`/assets/ui/particles/${t}.png`);
      let idx = 0;
      for (const st of compiled.steps) {
        if (st.op === 'sprite' && st.t && templates[st.t]?.tag) {
          urls.add(`/assets/ui/particles/${templates[st.t]!.tag}.png`);
          spawns.push({ step: st, template: templates[st.t]!, instanceIdx: idx++, attackerSide: side === 'player' ? 'enemy' : 'player' });
        }
      }
      if (status === 'frz') urls.add('/assets/ui/particles/ice_cube.png');
      const loaded = await this.preloadImages([...urls]);
      const selfLayout = { player: anchor, enemy: anchor, gbaScale: layout.gbaScale };
      const frames = Math.max(28, Math.min(54, compiled.durationFrames));
      await ctx.tweenFrames(frames, (p, f) => {
        if (sprite && status === 'par') {
          const tf = `translateX(${f % 2 === 0 ? 3 : -3}px)`;
          sprite.style.transform = tf;
          this.applyMonMask(side, {
            color: '#facc15',
            opacity: f % 6 < 3 ? 0.52 : 0.15,
            transform: tf,
          });
        }
        this.drawCanvas((c) => {
          for (const sp of spawns) {
            const evald = evaluateSpawnedSprite(sp, f, selfLayout);
            if (!evald) continue;
            const img = loaded.get(`/assets/ui/particles/${evald.tag}.png`);
            if (!img || !img.complete || img.naturalWidth === 0) continue;
            this.drawSheetTile(c, img, evald.tile, evald.fw, evald.fh, evald.x, evald.y, selfLayout.gbaScale, evald.alpha, evald.hFlip, evald.vFlip, evald.rotDeg, evald.scaleX, evald.scaleY);
          }
          if (status === 'frz') {
            const iceImg = loaded.get('/assets/ui/particles/ice_cube.png');
            if (iceImg && iceImg.complete && iceImg.naturalWidth > 0) {
              const a = p < 0.25 ? p * 3.2 : p > 0.75 ? (1 - p) * 3.2 : 0.8;
              this.drawSheetTile(c, iceImg, 0, 64, 64, anchor.x, anchor.y, 1.65, a);
            }
          }
        });
      });
      this.clearCanvas();
      this.clearMonMasks();
      if (sprite) sprite.style.transform = '';
    }
  }

  private async playStatShimmer(
    ctx: { waitFrames: (n: number) => Promise<void>; tweenFrames: (n: number, fn: (p: number, f: number) => void) => Promise<void> },
    side: 'player' | 'enemy',
    direction: 'up' | 'down',
    sharply: boolean
  ): Promise<void> {
    const maskSrc = direction === 'up' ? '/assets/ui/anim_bgs/stat_up.png' : '/assets/ui/anim_bgs/stat_down.png';
    await this.preloadImages([maskSrc]);
    const frames = sharply ? 34 : 26;
    await ctx.tweenFrames(frames, (p) => {
      const shift = direction === 'up' ? Math.round(-p * 96) : Math.round(p * 96);
      this.applyMonMask(side, {
        imageUrl: maskSrc,
        bgPosY: shift,
        opacity: Math.sin(p * Math.PI) * 0.85,
      });
    });
    this.clearMonMasks();
  }

  private drawBallSprite(
    c: CanvasRenderingContext2D,
    img: HTMLImageElement,
    x: number,
    y: number,
    frameIdx: number,
    deg: number,
    scale: number
  ): void {
    if (!img.complete || img.naturalWidth === 0) return;
    const size = 16 * scale;
    c.save();
    c.translate(x, y);
    c.rotate((deg * Math.PI) / 180);
    c.imageSmoothingEnabled = false;
    c.drawImage(img, 0, frameIdx * 16, 16, 16, -size / 2, -size / 2, size, size);
    c.restore();
  }

  private drawSheetTile(
    c: CanvasRenderingContext2D,
    img: HTMLImageElement,
    tileIdx: number,
    fw: number,
    fh: number,
    cx: number,
    cy: number,
    scale: number,
    alpha = 1,
    hFlip = false,
    vFlip = false,
    rotDeg = 0,
    scaleX = 1,
    scaleY = 1
  ): void {
    if (!img.complete || img.naturalWidth === 0) return;
    const rect = computeGbaFrameRect(tileIdx, fw, fh, img.naturalWidth, img.naturalHeight);
    const dw = rect.sw * scale * scaleX;
    const dh = rect.sh * scale * scaleY;
    c.save();
    c.globalAlpha = Math.max(0, Math.min(1, alpha));
    c.translate(cx, cy);
    if (rotDeg !== 0) c.rotate((rotDeg * Math.PI) / 180);
    if (hFlip || vFlip) c.scale(hFlip ? -1 : 1, vFlip ? -1 : 1);
    c.imageSmoothingEnabled = false;
    c.drawImage(img, rect.sx, rect.sy, rect.sw, rect.sh, -dw / 2, -dh / 2, dw, dh);
    c.restore();
  }

  private drawCanvas(fn: (c: CanvasRenderingContext2D) => void): void {
    if (!this.fxCanvas) return;
    const c = this.fxCanvas.getContext('2d');
    if (!c) return;
    c.clearRect(0, 0, this.fxCanvas.width, this.fxCanvas.height);
    fn(c);
  }

  private clearCanvas(): void {
    if (!this.fxCanvas) return;
    const c = this.fxCanvas.getContext('2d');
    if (c) c.clearRect(0, 0, this.fxCanvas.width, this.fxCanvas.height);
  }

  private startWeatherLoop(): void {
    if (this.weatherRaf !== null || typeof window === 'undefined') return;
    const rainImg = this.preloadImage('/assets/ui/particles/rain_drops.png');
    const sunImg = this.preloadImage('/assets/ui/particles/sunlight.png');
    const sandImg = this.preloadImage('/assets/ui/particles/flying_dirt.png');
    const hailImg = this.preloadImage('/assets/ui/particles/hail.png');
    let tick = 0;
    const loop = () => {
      if (!this.weatherCanvas || this.activeWeather === 'none') {
        this.weatherRaf = null;
        return;
      }
      const c = this.weatherCanvas.getContext('2d');
      if (c) {
        c.clearRect(0, 0, 480, 278);
        tick += 1;
        if (this.activeWeather === 'rain' && rainImg.complete && rainImg.naturalWidth > 0) {
          const tile = Math.floor(tick / 4) % 2 === 0 ? 0 : 4;
          for (let i = 0; i < 16; i++) {
            const rx = ((i * 37 + tick * 3) % 510) - 15;
            const ry = ((i * 53 + tick * 7) % 300) - 15;
            this.drawSheetTile(c, rainImg, tile, 16, 16, rx, ry, 1.35, 0.85);
          }
        } else if (this.activeWeather === 'sun' && sunImg.complete && sunImg.naturalWidth > 0) {
          const alpha = 0.28 + Math.sin(tick * 0.06) * 0.1;
          for (let i = 0; i < 3; i++) {
            this.drawSheetTile(c, sunImg, 0, 32, 32, 72 + i * 110 + Math.sin(tick * 0.03) * 16, 48 + i * 24, 3.2, alpha);
          }
        } else if (this.activeWeather === 'sandstorm' && sandImg.complete && sandImg.naturalWidth > 0) {
          for (let i = 0; i < 16; i++) {
            const sx = (i * 41 + tick * 10) % 500;
            const sy = (i * 29 + Math.sin(tick * 0.1 + i) * 16 + 278) % 278;
            this.drawSheetTile(c, sandImg, 0, 32, 32, sx, sy, 1.1, 0.7);
          }
        } else if (this.activeWeather === 'hail' && hailImg.complete && hailImg.naturalWidth > 0) {
          for (let i = 0; i < 14; i++) {
            const hx = ((i * 47 + tick * 2) % 500) - 10;
            const hy = (i * 31 + tick * 5) % 278;
            this.drawSheetTile(c, hailImg, (i % 3) * 4, 16, 16, hx, hy, 1.3, 0.9);
          }
        }
      }
      this.weatherRaf = window.requestAnimationFrame(loop);
    };
    this.weatherRaf = window.requestAnimationFrame(loop);
  }

  private stopWeatherLoop(): void {
    if (this.weatherRaf !== null && typeof window !== 'undefined') {
      window.cancelAnimationFrame(this.weatherRaf);
      this.weatherRaf = null;
    }
    if (this.weatherCanvas) {
      const c = this.weatherCanvas.getContext('2d');
      if (c) c.clearRect(0, 0, this.weatherCanvas.width, this.weatherCanvas.height);
    }
  }
}
