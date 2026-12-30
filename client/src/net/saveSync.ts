import type { GameState } from '../core/gameState.ts';
import { GAME_SAVE_VERSION, parseGameState } from '../core/persistence.ts';
import type { StorageAdapter } from '../storage/browserStorage.ts';

export const SAVE_STORAGE_KEY = 'pokegrid_gamestate_v2';

export interface LocalSaveRecord {
  version: number;
  baseVersion: number;
  state: GameState;
  dirty: boolean;
}

export interface SaveSyncOptions {
  storage: StorageAdapter;
  sendSync: (version: number, state: GameState) => void;
  onHydrate: (state: GameState, version: number, message?: string) => void;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isNonNegInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0;
}

export function stripDisallowedItems(state: GameState): GameState {
  if (state.bag?.capsules) {
    state.bag.capsules.master_ball = 0;
  }
  if (state.bag?.items && 'master_ball' in state.bag.items) {
    state.bag.items.master_ball = 0;
  }
  return state;
}

export function loadLocalSave(storage: StorageAdapter): LocalSaveRecord | null {
  const raw = storage.getItem(SAVE_STORAGE_KEY);
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isPlainObject(parsed) || !('state' in parsed)) return null;

  const validated = parseGameState(JSON.stringify({ version: GAME_SAVE_VERSION, state: parsed.state }));
  if (!validated) return null;
  stripDisallowedItems(validated);

  // Step 2 envelope: { version, baseVersion?, state, dirty }
  if (typeof parsed.dirty === 'boolean' && isNonNegInt(parsed.version)) {
    const baseVersion = isNonNegInt(parsed.baseVersion)
      ? parsed.baseVersion
      : parsed.dirty
        ? Math.max(0, parsed.version - 1)
        : parsed.version;
    return {
      version: parsed.version,
      baseVersion,
      state: validated,
      dirty: parsed.dirty,
    };
  }

  // Legacy Step 1 envelope: { version: 1, state }
  return {
    version: 0,
    baseVersion: 0,
    state: validated,
    dirty: false,
  };
}

export class SaveSyncController {
  private readonly storage: StorageAdapter;
  private readonly sendSync: (version: number, state: GameState) => void;
  private readonly onHydrate: (state: GameState, version: number, message?: string) => void;

  private version = 0;
  private baseVersion = 0;
  private dirty = false;
  private localState: GameState | null = null;
  private localRevision = 0;
  private inFlightRevision: number | null = null;
  private conflictResends = 0;
  private inBattle = false;
  private pendingHydrate: { state: GameState; version: number; message?: string } | null = null;

  constructor(options: SaveSyncOptions) {
    this.storage = options.storage;
    this.sendSync = options.sendSync;
    this.onHydrate = options.onHydrate;

    const existing = loadLocalSave(this.storage);
    if (existing) {
      this.version = existing.version;
      this.baseVersion = existing.baseVersion;
      this.dirty = existing.dirty;
      this.localState = existing.state;
    }
  }

  public getVersion(): number {
    return this.version;
  }

  public getBaseVersion(): number {
    return this.baseVersion;
  }

  public isDirty(): boolean {
    return this.dirty;
  }

  public getInitialState(): GameState | null {
    return this.localState;
  }

  private persist(): void {
    if (!this.localState) return;
    const payload: LocalSaveRecord = {
      version: this.version,
      baseVersion: this.baseVersion,
      state: this.localState,
      dirty: this.dirty,
    };
    this.storage.setItem(SAVE_STORAGE_KEY, JSON.stringify(payload));
  }

  private dispatchSync(): void {
    if (!this.localState) return;
    this.inFlightRevision = this.localRevision;
    this.sendSync(this.version, this.localState);
  }

  private deliverServerState(state: GameState, version: number, message?: string): void {
    if (this.inBattle) {
      this.pendingHydrate = { state, version, message };
      return;
    }
    this.onHydrate(state, version, message);
  }

  public setInBattle(inBattle: boolean): void {
    this.inBattle = inBattle;
    if (!inBattle && this.pendingHydrate) {
      const next = this.pendingHydrate;
      this.pendingHydrate = null;
      this.onHydrate(next.state, next.version, next.message);
    }
  }

  /** Write {version, baseVersion, state, dirty:true} to localStorage FIRST, then send sync_state. */
  public commit(state: GameState): void {
    stripDisallowedItems(state);
    if (!this.dirty) {
      this.baseVersion = this.version;
      this.version = this.baseVersion + 1;
    } else if (this.version <= this.baseVersion) {
      this.version = this.baseVersion + 1;
    }
    this.dirty = true;
    this.conflictResends = 0;
    this.localState = state;
    this.localRevision += 1;
    this.persist();
    this.dispatchSync();
  }

  public onSaveOk(version: number): void {
    this.conflictResends = 0;
    this.baseVersion = version;
    if (this.inFlightRevision === null || this.inFlightRevision === this.localRevision) {
      this.version = version;
      this.dirty = false;
      this.inFlightRevision = null;
      this.persist();
      return;
    }
    // Newer local changes happened while the previous save was in flight: advance and resend.
    this.version = version + 1;
    this.dirty = true;
    this.persist();
    this.dispatchSync();
  }

  /**
   * Returns true if server copy was chosen (or queued), false if local copy was resent.
   */
  public onAuthOk(serverVersion: number, serverState: GameState | null): boolean {
    this.conflictResends = 0;
    if (this.dirty && this.localState && this.version > serverVersion) {
      this.baseVersion = serverVersion;
      this.version = serverVersion + 1;
      this.persist();
      this.dispatchSync();
      return false;
    }

    this.version = serverVersion;
    this.baseVersion = serverVersion;
    this.dirty = false;
    this.inFlightRevision = null;
    if (serverState) {
      stripDisallowedItems(serverState);
      this.localState = serverState;
      this.persist();
      this.deliverServerState(serverState, serverVersion);
      return true;
    }
    return false;
  }

  /**
   * Server copy wins EXCEPT when local save is dirty and based on the server's current version;
   * in that case resend local.
   */
  public onSaveConflict(serverVersion: number, serverState: GameState | null): boolean {
    if (this.dirty && this.localState && this.baseVersion === serverVersion && this.conflictResends < 2) {
      this.conflictResends += 1;
      this.version = serverVersion + 1;
      this.persist();
      this.dispatchSync();
      return false;
    }

    this.conflictResends = 0;
    this.dirty = false;
    this.version = serverVersion;
    this.baseVersion = serverVersion;
    this.inFlightRevision = null;
    if (serverState) {
      this.localState = serverState;
      this.persist();
      this.deliverServerState(serverState, serverVersion, 'Loaded newer server save.');
      return true;
    }
    return false;
  }

  public onSaveRejected(): void {
    this.inFlightRevision = null;
  }

  /** Directly queue or apply an authoritative server snapshot without marking dirty. */
  public applyServerState(state: GameState, version: number, message?: string): void {
    stripDisallowedItems(state);
    this.dirty = false;
    this.version = version;
    this.baseVersion = version;
    this.inFlightRevision = null;
    this.localState = state;
    this.persist();
    this.deliverServerState(state, version, message);
  }
}
