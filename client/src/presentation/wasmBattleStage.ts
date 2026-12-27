/**
 * Full-Screen Native FireRed Battle Stage.
 *
 * - Upper half (~54%): Pure 240x112 Battle Arena rendered from firered.wasm PPU
 *   (no duplicate emulator textbox).
 * - Lower half (~46%): Interactive FireRed-themed blue-teal gold-bordered
 *   message box + white purple-framed Fight/Bag/Pokemon/Run & Move cards,
 *   driven in real time by gDisplayedStringBattle + gBattleMons[0] from WASM.
 */
import type { BattleSoundEngine } from '../audio/soundEngine.ts';
import { WasmAudioStream } from '../audio/wasmAudioStream.ts';
import type { FireRedDatabase } from '../data/fireredTypes.ts';
import {
  type BattleOutcome,
  type FireRedWasmEngine,
  GBA_KEY,
  GBA_LCD_HEIGHT,
  GBA_LCD_WIDTH,
  HostInputMode,
} from '../wasm/fireredWasmClient.ts';

export interface WasmBattleStageCallbacks {
  onNeedBag: () => void;
  onNeedSwitch: () => void;
  onNeedEnemyAction?: () => void;
  onBattleFinished: (outcome: BattleOutcome) => void;
}

export class WasmBattleStage {
  private readonly root: HTMLElement;
  private readonly wasm: FireRedWasmEngine;
  private readonly sound: BattleSoundEngine;
  private readonly callbacks: WasmBattleStageCallbacks;

  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private offscreenCanvas: HTMLCanvasElement | null = null;
  private offscreenCtx: CanvasRenderingContext2D | null = null;
  private imageData: ImageData | null = null;

  private audioStream: WasmAudioStream | null = null;
  private rafId: number | null = null;
  private accumulatorMs = 0;
  private lastTs = 0;
  private heldKeys = 0;
  private queuedNewKeys = 0;
  private pausedForModal = false;
  private waitingForEnemy = false;
  private fastForward = false;
  private mounted = false;
  private ended = false;
  private onKeyDownBound: ((e: KeyboardEvent) => void) | null = null;
  private onKeyUpBound: ((e: KeyboardEvent) => void) | null = null;

  constructor(
    root: HTMLElement,
    wasm: FireRedWasmEngine,
    _db: FireRedDatabase,
    sound: BattleSoundEngine,
    callbacks: WasmBattleStageCallbacks
  ) {
    this.root = root;
    this.wasm = wasm;
    this.sound = sound;
    this.callbacks = callbacks;
  }

  public mount(): void {
    this.unmount();
    this.mounted = true;
    this.ended = false;
    this.pausedForModal = false;
    this.heldKeys = 0;
    this.queuedNewKeys = 0;
    this.root.style.padding = '0';
    this.root.style.background = '#000';

    // ORIGINAL FireRed battle only: full GBA frame (240x160) rendered by firered.wasm.
    // Top = battle scene (pokemon/sprites), bottom = original FireRed textbox/menu.
    // No custom HTML HUD layered on top of the original game.
    this.root.innerHTML = `
      <style>
        @keyframes fr-stage-enter {
          0% { opacity: 0; transform: scale(1.02); filter: brightness(2.8) saturate(0.2); }
          25% { opacity: 1; transform: scale(1); filter: brightness(1.4) saturate(0.8); }
          100% { opacity: 1; transform: scale(1); filter: brightness(1) saturate(1); }
        }
        .fr-ds-battle {
          position: fixed;
          inset: 0;
          width: 100vw;
          height: 100dvh;
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          background: #0f172a;
          overflow: hidden;
          user-select: none;
          -webkit-user-select: none;
          animation: fr-stage-enter 0.38s ease-out;
          z-index: 60;
          padding: max(8px, env(safe-area-inset-top, 8px)) 8px max(8px, env(safe-area-inset-bottom, 8px));
          gap: 10px;
        }
        .fr-ds-arena-bay {
          position: relative;
          width: 100%;
          flex: 1 1 auto;
          min-height: 0;
          display: flex;
          align-items: center;
          justify-content: center;
          background: #000;
          border-radius: 12px;
          border: 3px solid #334155;
          box-shadow: 0 18px 50px rgba(0, 0, 0, 0.72);
          overflow: hidden;
          max-width: min(100%, 960px);
        }
        .fr-ds-arena-canvas {
          width: 100%;
          height: 100%;
          max-width: 100%;
          max-height: 100%;
          aspect-ratio: 3 / 2;
          object-fit: contain;
          display: block;
          image-rendering: pixelated;
          image-rendering: crisp-edges;
          background: #000;
          cursor: pointer;
        }
        .fr-ds-top-pills {
          position: absolute;
          top: 8px;
          right: 8px;
          display: flex;
          gap: 6px;
          z-index: 6;
          opacity: 0.9;
        }
        .fr-ds-mini-pill {
          background: rgba(15, 23, 42, 0.82);
          color: #f8fafc;
          border: 1px solid rgba(255, 255, 255, 0.25);
          border-radius: 999px;
          padding: 4px 10px;
          font-size: 11px;
          font-family: ui-monospace, monospace;
          font-weight: 700;
          cursor: pointer;
          backdrop-filter: blur(4px);
        }
        .fr-ds-touch-controls {
          width: 100%;
          max-width: min(100%, 960px);
          flex: 0 0 auto;
          display: flex;
          justify-content: space-between;
          align-items: center;
          padding: 8px 14px;
          background: #1e293b;
          border: 2px solid #334155;
          border-radius: 14px;
          z-index: 7;
        }
        .fr-ds-dpad, .fr-ds-ab { pointer-events: auto; display: grid; gap: 6px; }
        .fr-ds-dpad { grid-template-columns: 44px 44px 44px; grid-template-rows: 40px 40px 40px; }
        .fr-ds-ab { grid-template-columns: 56px 56px; gap: 12px; align-items: center; }
        .fr-ds-kb-hint {
          color: #94a3b8;
          font: 600 11px/1.3 ui-monospace, monospace;
          text-align: center;
          display: none;
        }
        .fr-ds-padbtn {
          background: rgba(248,248,248,0.12);
          color: #fff;
          border: 2px solid rgba(255,255,255,0.3);
          border-radius: 10px;
          font: 700 14px/1 ui-monospace, monospace;
          min-height: 40px;
          touch-action: manipulation;
          cursor: pointer;
        }
        .fr-ds-padbtn:active { background: rgba(248,248,248,0.32); }
        .fr-ds-padbtn.a { border-radius: 999px; min-height: 54px; background: rgba(216,72,56,0.38); border-color: rgba(248,113,113,0.65); }
        .fr-ds-padbtn.b { border-radius: 999px; min-height: 54px; background: rgba(72,104,216,0.38); border-color: rgba(147,197,253,0.65); }
        @media (min-width: 900px) {
          .fr-ds-touch-controls { padding: 6px 18px; }
          .fr-ds-dpad { grid-template-columns: 36px 36px 36px; grid-template-rows: 32px 32px 32px; }
          .fr-ds-padbtn { min-height: 32px; font-size: 12px; }
          .fr-ds-padbtn.a, .fr-ds-padbtn.b { min-height: 44px; }
          .fr-ds-kb-hint { display: block; }
        }
      </style>
      <div class="fr-ds-battle">
        <div class="fr-ds-arena-bay">
          <div class="fr-ds-top-pills">
            <button id="fr-wasm-mute" type="button" class="fr-ds-mini-pill">${this.sound.muted ? '🔇 Muted' : '🔊 Sound'}</button>
            <button id="fr-wasm-ff" type="button" class="fr-ds-mini-pill">1x Speed</button>
          </div>
          <canvas id="fr-wasm-canvas" class="fr-ds-arena-canvas" width="${GBA_LCD_WIDTH}" height="${GBA_LCD_HEIGHT}"></canvas>
        </div>
        <div class="fr-ds-touch-controls" aria-hidden="false">
          <div class="fr-ds-dpad">
            <span></span><button type="button" class="fr-ds-padbtn" data-key="UP">▲</button><span></span>
            <button type="button" class="fr-ds-padbtn" data-key="LEFT">◀</button><button type="button" class="fr-ds-padbtn" data-key="DOWN">▼</button><button type="button" class="fr-ds-padbtn" data-key="RIGHT">▶</button>
            <span></span><span></span><span></span>
          </div>
          <div class="fr-ds-kb-hint">ARROWS / WASD · Z / ENTER = A · X / ESC = B</div>
          <div class="fr-ds-ab">
            <button type="button" class="fr-ds-padbtn b" data-key="B">B</button>
            <button type="button" class="fr-ds-padbtn a" data-key="A">A</button>
          </div>
        </div>
      </div>
    `;

    this.canvas = this.root.querySelector('#fr-wasm-canvas');
    this.ctx = this.canvas?.getContext('2d') ?? null;


    this.offscreenCanvas = document.createElement('canvas');
    this.offscreenCanvas.width = GBA_LCD_WIDTH;
    this.offscreenCanvas.height = GBA_LCD_HEIGHT;
    this.offscreenCtx = this.offscreenCanvas.getContext('2d');
    this.imageData = this.offscreenCtx ? this.offscreenCtx.createImageData(GBA_LCD_WIDTH, GBA_LCD_HEIGHT) : null;

    const muteBtn = this.root.querySelector<HTMLButtonElement>('#fr-wasm-mute');
    muteBtn?.addEventListener('click', () => {
      this.sound.muted = !this.sound.muted;
      muteBtn.textContent = this.sound.muted ? '🔇 Muted' : '🔊 Sound';
    });

    const ffBtn = this.root.querySelector<HTMLButtonElement>('#fr-wasm-ff');
    ffBtn?.addEventListener('click', () => {
      this.fastForward = !this.fastForward;
      ffBtn.textContent = this.fastForward ? '2x Speed' : '1x Speed';
    });

    this.canvas?.addEventListener('click', () => {
      this.sound.unlock();
      if (!this.pausedForModal) {
        this.queuedNewKeys |= GBA_KEY.A;
      }
    });

    this.canvas?.addEventListener('contextmenu', (ev) => {
      ev.preventDefault();
      this.sound.unlock();
      if (!this.pausedForModal) {
        this.queuedNewKeys |= GBA_KEY.B;
      }
    });

    const keyMap: Record<string, number> = {
      UP: GBA_KEY.UP, DOWN: GBA_KEY.DOWN, LEFT: GBA_KEY.LEFT, RIGHT: GBA_KEY.RIGHT,
      A: GBA_KEY.A, B: GBA_KEY.B,
    };
    this.root.querySelectorAll<HTMLButtonElement>('[data-key]').forEach((btn) => {
      const bit = keyMap[btn.dataset.key ?? ''];
      if (!bit) return;
      const press = (e: Event) => {
        e.preventDefault();
        this.sound.unlock();
        if (this.pausedForModal) return;
        if (!(this.heldKeys & bit)) {
          this.queuedNewKeys |= bit;
        }
        this.heldKeys |= bit;
      };
      const release = () => {
        this.heldKeys &= ~bit;
      };
      btn.addEventListener('pointerdown', press);
      btn.addEventListener('pointerup', release);
      btn.addEventListener('pointerleave', release);
      btn.addEventListener('pointercancel', release);
    });

    this.onKeyDownBound = (e: KeyboardEvent) => {
      const bit = this.mapKeyboardCode(e.code);
      if (!bit || this.pausedForModal) return;
      e.preventDefault();
      e.stopPropagation();
      this.sound.unlock();
      if (!(this.heldKeys & bit)) {
        this.queuedNewKeys |= bit;
      }
      this.heldKeys |= bit;
    };
    this.onKeyUpBound = (e: KeyboardEvent) => {
      const bit = this.mapKeyboardCode(e.code);
      if (!bit) return;
      e.stopPropagation();
      this.heldKeys &= ~bit;
    };
    window.addEventListener('keydown', this.onKeyDownBound, true);
    window.addEventListener('keyup', this.onKeyUpBound, true);

    this.audioStream = new WasmAudioStream(this.wasm, this.sound);
    this.audioStream.start();
    this.wasm.stepFrame(0, 0);
    this.flushSounds();
    this.blitArena();
    this.syncLowerHud(true);

    this.lastTs = performance.now();
    this.accumulatorMs = 0;
    this.rafId = requestAnimationFrame((ts) => this.tick(ts));
  }

  public submitBagItem(itemId: number, partyIdx = 0, moveIdx = 0): void {
    const packed = (partyIdx & 0xff) | ((moveIdx & 0xff) << 8);
    this.wasm.submitInput(HostInputMode.BAG, itemId, packed);
    this.pausedForModal = false;
    this.syncLowerHud(true);
  }

  public submitSwitch(partyIdx: number): void {
    this.wasm.submitInput(HostInputMode.SWITCH, partyIdx, 0);
    this.pausedForModal = false;
    this.syncLowerHud(true);
  }

  public submitEnemyAction(kind: 0 | 1 | 2, idx: number): void {
    this.wasm.submitEnemyAction(kind, idx);
    this.waitingForEnemy = false;
  }

  public unmount(): void {
    this.mounted = false;
    this.audioStream?.stop();
    this.audioStream = null;
    this.wasm.stopAllSound();
    this.root.style.padding = '';
    this.root.style.background = '';
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.onKeyDownBound) {
      window.removeEventListener('keydown', this.onKeyDownBound, true);
      this.onKeyDownBound = null;
    }
    if (this.onKeyUpBound) {
      window.removeEventListener('keyup', this.onKeyUpBound, true);
      this.onKeyUpBound = null;
    }
    this.heldKeys = 0;
    this.queuedNewKeys = 0;
  }

  private mapKeyboardCode(code: string): number {
    switch (code) {
      case 'ArrowUp':
      case 'KeyW':
        return GBA_KEY.UP;
      case 'ArrowDown':
      case 'KeyS':
        return GBA_KEY.DOWN;
      case 'ArrowLeft':
      case 'KeyA':
        return GBA_KEY.LEFT;
      case 'ArrowRight':
      case 'KeyD':
        return GBA_KEY.RIGHT;
      case 'KeyZ':
      case 'Enter':
      case 'Space':
        return GBA_KEY.A;
      case 'KeyX':
      case 'Escape':
      case 'Backspace':
        return GBA_KEY.B;
      default:
        return 0;
    }
  }

  private tick(ts: number): void {
    if (!this.mounted || this.ended) return;
    const dt = Math.min(80, Math.max(0, ts - this.lastTs));
    this.lastTs = ts;

    if (!this.pausedForModal) {
      const frameDuration = 1000 / 60;
      this.accumulatorMs += dt * (this.fastForward ? 2 : 1);
      let steps = 0;
      while (this.accumulatorMs >= frameDuration && steps < 4) {
        this.accumulatorMs -= frameDuration;
        this.wasm.stepFrame(this.heldKeys, this.queuedNewKeys);
        this.queuedNewKeys = 0;
        steps++;
        this.flushSounds();
        if (this.checkTransitions()) break;
      }
      if (steps > 0) {
        this.blitArena();
        this.syncLowerHud(false);
      }
    }

    if (this.mounted && !this.ended) {
      this.rafId = requestAnimationFrame((nextTs) => this.tick(nextTs));
    }
  }

  private blitArena(): void {
    if (!this.ctx || !this.offscreenCtx || !this.offscreenCanvas || !this.imageData) return;
    this.imageData.data.set(this.wasm.getFrameRgba());
    this.offscreenCtx.putImageData(this.imageData, 0, 0);
    // Full original FireRed GBA frame (240x160): top battle scene + bottom original textbox/menus.
    this.ctx.drawImage(this.offscreenCanvas, 0, 0, GBA_LCD_WIDTH, GBA_LCD_HEIGHT, 0, 0, GBA_LCD_WIDTH, GBA_LCD_HEIGHT);
  }

  private syncLowerHud(_force: boolean): void {
    // Original mode: the FireRed engine renders its own textbox/menu inside the WASM frame.
    // No custom HTML HUD overlay.
  }

  private flushSounds(): void {
    // Drain host telemetry queue; all SE/BGM/cry audio is rendered natively
    // by the decomp m4a mixer in firered.wasm via WasmAudioStream.
    this.wasm.pollSoundEvents();
  }

  private checkTransitions(): boolean {
    const inputState = this.wasm.getInputState();
    const outcome = this.wasm.getBattleOutcome();
    if (inputState === HostInputMode.OVER) {
      this.ended = true;
      this.blitArena();
      this.callbacks.onBattleFinished(outcome || 1);
      return true;
    }
    if (inputState === HostInputMode.BAG) {
      this.pausedForModal = true;
      this.heldKeys = 0;
      this.queuedNewKeys = 0;
      this.callbacks.onNeedBag();
      return true;
    }
    if (inputState === HostInputMode.SWITCH) {
      this.pausedForModal = true;
      this.heldKeys = 0;
      this.queuedNewKeys = 0;
      this.callbacks.onNeedSwitch();
      return true;
    }
    if (inputState === HostInputMode.ENEMY_WAIT) {
      if (!this.waitingForEnemy) {
        this.waitingForEnemy = true;
        this.callbacks.onNeedEnemyAction?.();
      }
      return false;
    }
    this.waitingForEnemy = false;
    return false;
  }
}
