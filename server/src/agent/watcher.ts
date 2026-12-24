import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import type { RemoteImportResult } from './api.js';
import type { AgentStore, AgentState, WatchedUploadState } from './home.js';

export interface AgentWatchLogger {
  log(message: string): void;
  warn(message: string): void;
}

export interface RemoteWatcherOptions {
  /** Folder containing completed .replay files (read only; never modified/deleted). */
  watchDir: string;
  store: AgentStore;
  upload: (filePath: string, fileName: string, size: number) => Promise<RemoteImportResult>;
  /** How often to scan the folder. Default 60 seconds. */
  intervalMs?: number;
  /** A file must have been untouched for this long before it is uploaded. Default 30 seconds. */
  settleMs?: number;
  /** First retry delay after a failed upload; doubles per attempt. Default intervalMs. */
  retryBaseMs?: number;
  /** Maximum retry delay after repeated failures. Default 60 minutes. */
  retryMaxMs?: number;
  now?: () => number;
  logger?: AgentWatchLogger;
}

export interface RemoteScanStats {
  files: number;
  uploaded: number;
  reparsed: number;
  duplicates: number;
  unchanged: number;
  waiting: number;
  retrying: number;
  failed: number;
}

/**
 * Cloud counterpart to the local ReplayWatcher: polls a user's Fortnite Demos
 * folder and uploads settled .replay files to their cloud library through the
 * presigned S3 upload API. Source files are only read, never modified/deleted.
 * State is persisted locally so unchanged files are not re-uploaded.
 */
export class RemoteReplayWatcher {
  private readonly watchDir: string;
  private readonly intervalMs: number;
  private readonly settleMs: number;
  private readonly retryBaseMs: number;
  private readonly retryMaxMs: number;
  private readonly now: () => number;
  private readonly logger: AgentWatchLogger;
  private readonly stateStore: AgentStore;
  private timer: NodeJS.Timeout | null = null;
  private currentScan: Promise<RemoteScanStats> | null = null;
  private stopped = false;
  private state: AgentState | null = null;
  private lastDirectoryError: string | null = null;

  constructor(private readonly options: RemoteWatcherOptions) {
    this.watchDir = path.resolve(options.watchDir);
    this.intervalMs = options.intervalMs ?? 60_000;
    this.settleMs = options.settleMs ?? 30_000;
    this.retryBaseMs = options.retryBaseMs ?? this.intervalMs;
    this.retryMaxMs = options.retryMaxMs ?? 60 * 60_000;
    this.now = options.now ?? (() => Date.now());
    this.logger = options.logger ?? console;
    this.stateStore = options.store;
    for (const [name, value] of [
      ['intervalMs', this.intervalMs],
      ['settleMs', this.settleMs],
      ['retryBaseMs', this.retryBaseMs],
      ['retryMaxMs', this.retryMaxMs],
    ] as const) {
      if (!Number.isFinite(value) || value <= 0) {
        throw new Error(`RemoteReplayWatcher ${name} must be a positive number.`);
      }
    }
  }

  get directory(): string {
    return this.watchDir;
  }

  /** Starts an immediate scan and then repeats on the configured interval. */
  start(): void {
    if (this.timer) return;
    this.stopped = false;
    void this.scan().catch((error: unknown) => {
      this.logger.warn(`[watch] Scan failed: ${error instanceof Error ? error.message : String(error)}`);
    });
    this.timer = setInterval(() => {
      void this.scan().catch((error: unknown) => {
        this.logger.warn(`[watch] Scan failed: ${error instanceof Error ? error.message : String(error)}`);
      });
    }, this.intervalMs);
  }

  async stop(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.stopped = true;
    if (this.currentScan) await this.currentScan;
  }

  /** Runs one scan. Overlapping calls share the in-flight scan. */
  scan(): Promise<RemoteScanStats> {
    if (this.currentScan) return this.currentScan;
    const run = this.runScan().finally(() => {
      this.currentScan = null;
    });
    this.currentScan = run;
    return run;
  }

  private async ensureState(): Promise<AgentState> {
    if (!this.state) this.state = await this.stateStore.loadState();
    return this.state;
  }

  private async persistState(): Promise<void> {
    if (this.state) await this.stateStore.saveState(this.state);
  }

  private async runScan(): Promise<RemoteScanStats> {
    const state = await this.ensureState();
    const stats: RemoteScanStats = {
      files: 0,
      uploaded: 0,
      reparsed: 0,
      duplicates: 0,
      unchanged: 0,
      waiting: 0,
      retrying: 0,
      failed: 0,
    };

    let entries;
    try {
      entries = await readdir(this.watchDir, { withFileTypes: true });
      this.lastDirectoryError = null;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message !== this.lastDirectoryError) {
        this.logger.warn(`[watch] Cannot read ${this.watchDir}: ${message}`);
        this.lastDirectoryError = message;
      }
      return stats;
    }

    const files = entries
      .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.replay'))
      .map((entry) => entry.name)
      .sort();
    stats.files = files.length;

    for (const fileName of files) {
      if (this.stopped) break;
      await this.considerFile(state, path.join(this.watchDir, fileName), fileName, stats);
    }

    this.logger.log(this.formatScan(stats));
    return stats;
  }

  private formatScan(stats: RemoteScanStats): string {
    const filesLabel = `${stats.files} replay ${stats.files === 1 ? 'file' : 'files'}`;
    const parts: string[] = [];
    if (stats.uploaded > 0) parts.push(`${stats.uploaded} uploaded`);
    if (stats.reparsed > 0) parts.push(`${stats.reparsed} reparsed`);
    if (stats.duplicates > 0) parts.push(`${stats.duplicates} already known`);
    if (stats.unchanged > 0) parts.push(`${stats.unchanged} unchanged`);
    if (stats.waiting > 0) parts.push(`${stats.waiting} waiting for writes to settle`);
    if (stats.retrying > 0) parts.push(`${stats.retrying} waiting to retry`);
    if (stats.failed > 0) parts.push(`${stats.failed} failed`);
    return `[watch] Scan: ${filesLabel} — ${parts.length > 0 ? parts.join(', ') : 'nothing to do'}`;
  }

  private async considerFile(
    state: AgentState,
    filePath: string,
    fileName: string,
    stats: RemoteScanStats,
  ): Promise<void> {
    let info;
    try {
      info = await stat(filePath);
    } catch {
      return; // File vanished or cannot be statted; never touch it.
    }
    if (!info.isFile()) return;
    if (info.size <= 0) {
      stats.waiting += 1;
      return;
    }

    const size = info.size;
    const mtimeMs = Math.floor(info.mtimeMs);
    const nowMs = this.now();

    // Still being written (or only just finished): wait until it has been quiet.
    if (nowMs - mtimeMs < this.settleMs) {
      stats.waiting += 1;
      return;
    }

    const previous = state.files[filePath];
    const sameInput = previous !== undefined && previous.size === size && previous.mtimeMs === mtimeMs;

    if (sameInput) {
      if (previous.status === 'imported') {
        stats.unchanged += 1;
        return;
      }
      if (previous.status === 'error') {
        const attempts = Math.max(1, previous.attempts);
        const delay = Math.min(this.retryMaxMs, this.retryBaseMs * 2 ** Math.min(attempts - 1, 10));
        const lastAttempt = Date.parse(previous.lastAttemptAt);
        if (Number.isFinite(lastAttempt) && nowMs - lastAttempt < delay) {
          stats.retrying += 1;
          return;
        }
      }
    }

    const attempts = sameInput && previous.status === 'error' ? previous.attempts + 1 : 1;
    const attemptedAt = new Date(nowMs).toISOString();

    try {
      const result = await this.options.upload(filePath, fileName, size);
      const watched: WatchedUploadState = {
        path: filePath,
        fileName,
        size,
        mtimeMs,
        matchId: result.match.id,
        status: 'imported',
        error: null,
        attempts: 0,
        lastAttemptAt: attemptedAt,
      };
      state.files[filePath] = watched;
      await this.persistState();

      if (result.reparsed) {
        stats.reparsed += 1;
        this.logger.log(`[watch] Reparsed ${fileName} in your cloud library`);
      } else if (result.duplicate) {
        stats.duplicates += 1;
        this.logger.log(`[watch] ${fileName} was already in your cloud library`);
      } else {
        stats.uploaded += 1;
        const bots = result.match.lobby?.bots;
        const realPlayers = result.match.lobby?.realPlayers;
        const summary =
          typeof bots === 'number' && typeof realPlayers === 'number'
            ? ` (${bots} bots, ${realPlayers} real players)`
            : '';
        this.logger.log(`[watch] Uploaded ${fileName}${summary}`);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const watched: WatchedUploadState = {
        path: filePath,
        fileName,
        size,
        mtimeMs,
        matchId: previous?.matchId ?? null,
        status: 'error',
        error: message,
        attempts,
        lastAttemptAt: attemptedAt,
      };
      state.files[filePath] = watched;
      await this.persistState();
      stats.failed += 1;
      this.logger.warn(`[watch] Could not upload ${fileName} (attempt ${attempts}): ${message}`);
    }
  }
}
