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
  MON_DATA,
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
  private readonly db: FireRedDatabase;
  private readonly sound: BattleSoundEngine;
  private readonly callbacks: WasmBattleStageCallbacks;

  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private textCanvas: HTMLCanvasElement | null = null;
  private textCtx: CanvasRenderingContext2D | null = null;
  private lowerTouchEl: HTMLElement | null = null;
  private lastHudMode: number = -1;
  private activeSlot = 0;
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
    db: FireRedDatabase,
    sound: BattleSoundEngine,
    callbacks: WasmBattleStageCallbacks
  ) {
    this.root = root;
    this.wasm = wasm;
    this.db = db;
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
          background: #000;
          overflow: hidden;
          user-select: none;
          -webkit-user-select: none;
          animation: fr-stage-enter 0.38s ease-out;
          z-index: 60;
        }
        .fr-ds-arena-bay {
          position: relative;
          width: 100%;
          flex: 1 1 56%;
          min-height: 0;
          display: flex;
          align-items: center;
          justify-content: center;
          background: #000;
          overflow: hidden;
        }
        .fr-ds-arena-canvas {
          width: 100%;
          height: 100%;
          max-width: 100%;
          max-height: 100%;
          aspect-ratio: 240 / 112;
          object-fit: contain;
          display: block;
          image-rendering: pixelated;
          image-rendering: crisp-edges;
          background: #000;
          cursor: pointer;
        }
        .fr-ds-top-pills {
          position: absolute;
          top: max(8px, env(safe-area-inset-top, 8px));
          right: 10px;
          display: flex;
          gap: 6px;
          z-index: 6;
          opacity: 0.88;
        }
        .fr-ds-mini-pill {
          background: rgba(15, 23, 42, 0.78);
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
        .fr-ds-lower-bay {
          position: relative;
          width: 100%;
          flex: 0 0 44%;
          min-height: 180px;
          background: #1c2d3d;
          border-top: 4px solid #d4a644;
          display: flex;
          align-items: center;
          justify-content: center;
          padding: 10px 12px max(10px, env(safe-area-inset-bottom, 10px));
          box-sizing: border-box;
        }
        .fr-ds-text-canvas {
          width: 100%;
          height: 100%;
          max-width: 820px;
          aspect-ratio: 240 / 48;
          object-fit: contain;
          display: block;
          image-rendering: pixelated;
          image-rendering: crisp-edges;
          cursor: pointer;
        }
        .fr-ds-touch-panel {
          width: 100%;
          max-width: 720px;
          height: 100%;
          display: flex;
          flex-direction: column;
          justify-content: center;
          gap: 8px;
        }
        .fr-ds-prompt {
          color: #f8fafc;
          font: 800 14px/1.3 'FireRedPixel', ui-monospace, monospace;
          text-shadow: 1px 1px 0 #0f172a;
          text-align: center;
        }
        .fr-ds-cmd-grid {
          display: grid;
          grid-template-columns: repeat(2, 1fr);
          gap: 10px;
          flex: 1;
          max-height: 180px;
        }
        .fr-ds-cmd-btn {
          border-radius: 10px;
          border: 3px solid #231f20;
          background: #f8fafc;
          color: #1e293b;
          font: 900 16px/1.1 'FireRedPixel', ui-monospace, monospace;
          cursor: pointer;
          touch-action: manipulation;
          box-shadow: inset 0 -3px 0 rgba(0, 0, 0, 0.14);
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          gap: 4px;
          padding: 8px;
        }
        .fr-ds-cmd-btn:active:not(:disabled) { transform: translateY(1px); }
        .fr-ds-cmd-btn:disabled { opacity: 0.45; cursor: not-allowed; }
        .fr-ds-cmd-btn.fight { background: #fee2e2; border-color: #991b1b; color: #7f1d1d; }
        .fr-ds-cmd-btn.bag { background: #fef3c7; border-color: #92400e; color: #78350f; }
        .fr-ds-cmd-btn.party { background: #dcfce7; border-color: #166534; color: #14532d; }
        .fr-ds-cmd-btn.run { background: #dbeafe; border-color: #1e40af; color: #1e3a8a; }
        .fr-ds-move-meta {
          font: 700 11px/1 ui-monospace, monospace;
          color: #475569;
        }
        .fr-ds-back-btn {
          align-self: flex-end;
          padding: 6px 14px;
          border-radius: 8px;
          border: 2px solid #231f20;
          background: #e2e8f0;
          color: #0f172a;
          font: 800 12px/1 ui-monospace, monospace;
          cursor: pointer;
        }
      </style>
      <div class="fr-ds-battle">
        <div class="fr-ds-arena-bay">
          <div class="fr-ds-top-pills">
            <button id="fr-wasm-mute" type="button" class="fr-ds-mini-pill">${this.sound.muted ? '🔇 Muted' : '🔊 Sound'}</button>
            <button id="fr-wasm-ff" type="button" class="fr-ds-mini-pill">1x Speed</button>
          </div>
          <canvas id="fr-wasm-canvas" class="fr-ds-arena-canvas" width="${GBA_LCD_WIDTH}" height="112"></canvas>
        </div>
        <div class="fr-ds-lower-bay" id="fr-ds-lower-bay">
          <canvas id="fr-wasm-text-canvas" class="fr-ds-text-canvas" width="${GBA_LCD_WIDTH}" height="48"></canvas>
          <div id="fr-ds-touch-panel" class="fr-ds-touch-panel" style="display:none;"></div>
        </div>
      </div>
    `;

    this.canvas = this.root.querySelector('#fr-wasm-canvas');
    this.ctx = this.canvas?.getContext('2d') ?? null;
    this.textCanvas = this.root.querySelector('#fr-wasm-text-canvas');
    this.textCtx = this.textCanvas?.getContext('2d') ?? null;
    this.lowerTouchEl = this.root.querySelector('#fr-ds-touch-panel');
    this.lastHudMode = -1;
    this.activeSlot = 0;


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

    this.textCanvas?.addEventListener('click', () => {
      this.sound.unlock();
      if (!this.pausedForModal) {
        this.queuedNewKeys |= GBA_KEY.A;
      }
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

    this.sound.wasmAudio.setBattleEngine(this.wasm);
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
    this.activeSlot = partyIdx;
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
    this.sound.wasmAudio.setBattleEngine(null);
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
    if (!this.offscreenCtx || !this.offscreenCanvas || !this.imageData) return;
    this.imageData.data.set(this.wasm.getFrameRgba());
    this.offscreenCtx.putImageData(this.imageData, 0, 0);
    // Upper half: 240x112 FireRed battle arena
    this.ctx?.drawImage(this.offscreenCanvas, 0, 0, GBA_LCD_WIDTH, 112, 0, 0, GBA_LCD_WIDTH, 112);
    // Lower half dialogue strip: 240x48 FireRed textbox
    this.textCtx?.drawImage(this.offscreenCanvas, 0, 112, GBA_LCD_WIDTH, 48, 0, 0, GBA_LCD_WIDTH, 48);
  }

  private syncLowerHud(force: boolean): void {
    if (!this.lowerTouchEl || !this.textCanvas) return;
    const mode = this.wasm.getInputState();
    if (!force && mode === this.lastHudMode) return;
    this.lastHudMode = mode;

    if (mode === HostInputMode.ACTION) {
      this.textCanvas.style.display = 'none';
      this.lowerTouchEl.style.display = 'flex';
      const prompt = this.wasm.getDisplayedText() || 'What will your POKéMON do?';
      this.lowerTouchEl.innerHTML = `
        <div class="fr-ds-prompt">${prompt}</div>
        <div class="fr-ds-cmd-grid">
          <button type="button" class="fr-ds-cmd-btn fight" data-action="0">FIGHT</button>
          <button type="button" class="fr-ds-cmd-btn bag" data-action="1">BAG</button>
          <button type="button" class="fr-ds-cmd-btn party" data-action="2">POKéMON</button>
          <button type="button" class="fr-ds-cmd-btn run" data-action="3">RUN</button>
        </div>
      `;
      this.lowerTouchEl.querySelectorAll<HTMLButtonElement>('[data-action]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.sound.unlock();
          this.sound.playSfx('ui_confirm');
          this.wasm.submitInput(HostInputMode.ACTION, Number(btn.dataset.action), 0);
          this.syncLowerHud(true);
        });
      });
      return;
    }

    if (mode === HostInputMode.MOVE) {
      this.textCanvas.style.display = 'none';
      this.lowerTouchEl.style.display = 'flex';
      const moveBtns: string[] = [];
      for (let i = 0; i < 4; i++) {
        const moveId = this.wasm.getPlayerMonStat(this.activeSlot, MON_DATA.MOVE1 + i);
        const pp = this.wasm.getPlayerMonStat(this.activeSlot, MON_DATA.PP1 + i);
        const mv = moveId > 0 ? this.db.moves[String(moveId)] : undefined;
        if (!mv) {
          moveBtns.push(`<button type="button" class="fr-ds-cmd-btn" disabled>—</button>`);
        } else {
          const typeLbl = (this.db.types[mv.type] ?? 'NORMAL').toUpperCase();
          moveBtns.push(`
            <button type="button" class="fr-ds-cmd-btn" data-move="${i}" ${pp <= 0 ? 'disabled' : ''}>
              <span>${mv.name}</span>
              <span class="fr-ds-move-meta">${typeLbl} · PP ${pp}/${mv.pp}</span>
            </button>
          `);
        }
      }
      this.lowerTouchEl.innerHTML = `
        <div class="fr-ds-cmd-grid">${moveBtns.join('')}</div>
        <button type="button" class="fr-ds-back-btn" id="fr-ds-move-back">BACK</button>
      `;
      this.lowerTouchEl.querySelectorAll<HTMLButtonElement>('[data-move]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.sound.unlock();
          this.sound.playSfx('ui_confirm');
          this.wasm.submitInput(HostInputMode.MOVE, Number(btn.dataset.move), 1);
          this.syncLowerHud(true);
        });
      });
      this.lowerTouchEl.querySelector('#fr-ds-move-back')?.addEventListener('click', () => {
        this.sound.unlock();
        this.sound.playSfx('ui_cancel');
        this.queuedNewKeys |= GBA_KEY.B;
      });
      return;
    }

    this.lowerTouchEl.style.display = 'none';
    this.textCanvas.style.display = 'block';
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
