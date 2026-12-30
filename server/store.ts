import fs from 'node:fs';
import path from 'node:path';
import type { EventCodeEntry, PlayerRecord, RejectedSaveEntry } from '../shared/protocol.ts';

export const DEFAULT_BACKUP_INTERVAL_MS = 5 * 60 * 1000;
const MAX_REJECTED_SAVES = 200;

export interface JsonStoreOptions {
  filePath: string;
  backupDir: string;
  backupIntervalMs?: number;
}

interface PersistedEnvelope {
  version?: number;
  updatedAt?: number;
  players?: Record<string, PlayerRecord>;
  eventCodes?: Record<string, EventCodeEntry>;
  rejectedSaves?: RejectedSaveEntry[];
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function fsyncDirectory(dirPath: string): void {
  try {
    const dirFd = fs.openSync(dirPath, 'r');
    try {
      fs.fsyncSync(dirFd);
    } finally {
      fs.closeSync(dirFd);
    }
  } catch {
    // Some filesystems do not support fsync on directories.
  }
}

export class JsonStore {
  private readonly filePath: string;
  private readonly backupDir: string;
  private readonly backupIntervalMs: number;
  private readonly players = new Map<string, PlayerRecord>();
  private readonly eventCodes = new Map<string, EventCodeEntry>();
  private rejectedSaves: RejectedSaveEntry[] = [];
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private backupTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: JsonStoreOptions) {
    this.filePath = options.filePath;
    this.backupDir = options.backupDir;
    this.backupIntervalMs = options.backupIntervalMs ?? DEFAULT_BACKUP_INTERVAL_MS;
  }

  public getLatestBackupPath(): string | null {
    if (!fs.existsSync(this.backupDir)) return null;
    const files = fs
      .readdirSync(this.backupDir)
      .filter((f) => f.endsWith('.json'))
      .sort()
      .reverse();
    if (files.length === 0) return null;
    return path.join(this.backupDir, files[0]);
  }

  public load(): void {
    this.players.clear();
    this.eventCodes.clear();
    this.rejectedSaves = [];
    if (!fs.existsSync(this.filePath)) return;

    const latestBackup = this.getLatestBackupPath();
    const backupHint = latestBackup ? `Latest backup: ${latestBackup}` : 'Latest backup: none found';

    let rawText: string;
    let parsed: unknown;
    try {
      rawText = fs.readFileSync(this.filePath, 'utf8');
      parsed = JSON.parse(rawText);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      throw new Error(
        `[PokeGrid Store] Corrupt store file at ${this.filePath}: ${reason}. Refusing to start empty. ${backupHint}`
      );
    }

    if (!isPlainObject(parsed)) {
      throw new Error(
        `[PokeGrid Store] Corrupt store file at ${this.filePath}: expected JSON object root. Refusing to start empty. ${backupHint}`
      );
    }

    const env = parsed as PersistedEnvelope;
    if (env.players !== undefined && !isPlainObject(env.players)) {
      throw new Error(
        `[PokeGrid Store] Corrupt store file at ${this.filePath}: 'players' must be an object. Refusing to start empty. ${backupHint}`
      );
    }

    const mapObj = env.players ?? (parsed as Record<string, PlayerRecord>);
    for (const [id, rec] of Object.entries(mapObj)) {
      if (rec && typeof rec === 'object' && typeof rec.playerId === 'string') {
        this.players.set(id, rec);
      }
    }

    if (env.eventCodes !== undefined) {
      if (!isPlainObject(env.eventCodes)) {
        throw new Error(
          `[PokeGrid Store] Corrupt store file at ${this.filePath}: 'eventCodes' must be an object. Refusing to start empty. ${backupHint}`
        );
      }
      for (const [code, entry] of Object.entries(env.eventCodes)) {
        if (entry && typeof entry === 'object' && typeof entry.code === 'string') {
          this.eventCodes.set(code, entry);
        }
      }
    }

    if (Array.isArray(env.rejectedSaves)) {
      this.rejectedSaves = env.rejectedSaves.slice(-MAX_REJECTED_SAVES);
    }
  }

  public getPlayer(playerId: string): PlayerRecord | undefined {
    return this.players.get(playerId);
  }

  public setPlayer(record: PlayerRecord): void {
    this.players.set(record.playerId, record);
  }

  public getAllPlayers(): IterableIterator<PlayerRecord> {
    return this.players.values();
  }

  public playerCount(): number {
    return this.players.size;
  }

  public getEventCode(code: string): EventCodeEntry | undefined {
    return this.eventCodes.get(code);
  }

  public getAllEventCodes(): Set<string> {
    return new Set(this.eventCodes.keys());
  }

  public registerEventCodes(codes: string[]): number {
    const now = Date.now();
    let added = 0;
    for (const raw of codes) {
      const code = raw.trim().toUpperCase();
      if (!code || this.eventCodes.has(code)) continue;
      this.eventCodes.set(code, {
        code,
        playerId: null,
        createdAt: now,
        claimedAt: null,
      });
      added += 1;
    }
    return added;
  }

  public findPlayerByEventCode(code: string): PlayerRecord | undefined {
    const entry = this.eventCodes.get(code);
    if (!entry?.playerId) return undefined;
    return this.players.get(entry.playerId);
  }

  public recordRejectedSave(entry: RejectedSaveEntry): void {
    this.rejectedSaves.push(entry);
    if (this.rejectedSaves.length > MAX_REJECTED_SAVES) {
      this.rejectedSaves.splice(0, this.rejectedSaves.length - MAX_REJECTED_SAVES);
    }
  }

  public getRejectedSaves(): RejectedSaveEntry[] {
    return [...this.rejectedSaves];
  }

  private serialize(): string {
    return JSON.stringify({
      version: 1,
      updatedAt: Date.now(),
      players: Object.fromEntries(this.players),
      eventCodes: Object.fromEntries(this.eventCodes),
      rejectedSaves: this.rejectedSaves,
    });
  }

  private writeAtomic(targetPath: string, content: string): void {
    const dir = path.dirname(targetPath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${targetPath}.tmp`;
    const fd = fs.openSync(tmpPath, 'w');
    try {
      fs.writeFileSync(fd, content, 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmpPath, targetPath);
    fsyncDirectory(dir);
  }

  public saveNow(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    this.writeAtomic(this.filePath, this.serialize());
  }

  public scheduleSave(delayMs = 500): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      try {
        this.writeAtomic(this.filePath, this.serialize());
      } catch (err) {
        console.error('[PokeGrid Store] Atomic save failed:', err);
      }
    }, delayMs);
    this.saveTimer.unref?.();
  }

  public backupNow(now: Date = new Date()): string {
    const stamp = now.toISOString().replace(/[:.]/g, '-');
    const backupPath = path.join(this.backupDir, `store-${stamp}.json`);
    this.writeAtomic(backupPath, this.serialize());
    return backupPath;
  }

  public startBackupLoop(): void {
    if (this.backupTimer || this.backupIntervalMs <= 0) return;
    this.backupTimer = setInterval(() => {
      try {
        this.backupNow();
      } catch (err) {
        console.error('[PokeGrid Store] Scheduled backup failed:', err);
      }
    }, this.backupIntervalMs);
    this.backupTimer.unref?.();
  }

  public stop(flush = true): void {
    if (this.backupTimer) {
      clearInterval(this.backupTimer);
      this.backupTimer = null;
    }
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
      if (flush) {
        try {
          this.writeAtomic(this.filePath, this.serialize());
        } catch (err) {
          console.error('[PokeGrid Store] Final flush failed:', err);
        }
      }
    }
  }
}
