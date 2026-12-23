import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { importReplayFile } from './importer.js';
import type { ReplayDecoder } from './parser.js';
import type { MatchStore, WatchedFileState } from './store.js';

export interface WatchLogger {
  log(message: string): void;
  warn(message: string): void;
}

interface ScanStats {
  files: number;
  imported: number;
  reparsed: number;
  duplicates: number;
  unchanged: number;
  waiting: number;
  retrying: number;
  failed: number;
}

export interface ReplayWatcherOptions {
  /** Directory containing completed .replay files (usually a read-only mount). */
  watchDir: string;
  store: MatchStore;
  decoder: ReplayDecoder;
  uploadVersion: number;
  /** How often to scan the folder. Default 60 seconds. */
  intervalMs?: number;
  /** A file must have been untouched for this long before it is imported. Default 30 seconds. */
  settleMs?: number;
  /** First retry delay after a failed import; doubles per attempt. Default intervalMs. */
  retryBaseMs?: number;
  /** Maximum retry delay after repeated failures. Default 60 minutes. */
  retryMaxMs?: number;
  now?: () => number;
  logger?: WatchLogger;
}

/**
 * Polls a folder for .replay files and imports them without ever deleting or
 * modifying the source files. Files that are still being written (recent
 * mtime) are skipped until they have been quiet for settleMs; failed decodes
 * are recorded and retried with exponential backoff.
 */
export class ReplayWatcher {
  private readonly watchDir: string;
  private readonly intervalMs: number;
  private readonly settleMs: number;
  private readonly retryBaseMs: number;
  private readonly retryMaxMs: number;
  private readonly now: () => number;
  private readonly logger: WatchLogger;
  private timer: NodeJS.Timeout | null = null;
  private currentScan: Promise<void> | null = null;
  private stopped = false;
  private lastDirectoryError: string | null = null;

  constructor(private readonly options: ReplayWatcherOptions) {
    this.watchDir = path.resolve(options.watchDir);
    this.intervalMs = options.intervalMs ?? 60_000;
    this.settleMs = options.settleMs ?? 30_000;
    this.retryBaseMs = options.retryBaseMs ?? this.intervalMs;
    this.retryMaxMs = options.retryMaxMs ?? 60 * 60_000;
    this.now = options.now ?? (() => Date.now());
    this.logger = options.logger ?? console;
    for (const [name, value] of [
      ['intervalMs', this.intervalMs],
      ['settleMs', this.settleMs],
      ['retryBaseMs', this.retryBaseMs],
      ['retryMaxMs', this.retryMaxMs],
    ] as const) {
      if (!Number.isFinite(value) || value <= 0) {
        throw new Error(`ReplayWatcher ${name} must be a positive number.`);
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
    void this.scan();
    this.timer = setInterval(() => {
      void this.scan();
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
  scan(): Promise<void> {
    if (this.currentScan) return this.currentScan;
    const run = this.runScan().finally(() => {
      this.currentScan = null;
    });
    this.currentScan = run;
    return run;
  }

  private async runScan(): Promise<void> {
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
      return;
    }

    const files = entries
      .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.replay'))
      .map((entry) => entry.name)
      .sort();

    const stats: ScanStats = {
      files: files.length,
      imported: 0,
      reparsed: 0,
      duplicates: 0,
      unchanged: 0,
      waiting: 0,
      retrying: 0,
      failed: 0,
    };

    for (const fileName of files) {
      if (this.stopped) return;
      await this.considerFile(path.join(this.watchDir, fileName), fileName, stats);
    }

    this.logger.log(this.formatScan(stats));
  }

  private formatScan(stats: ScanStats): string {
    const filesLabel = `${stats.files} replay ${stats.files === 1 ? 'file' : 'files'}`;
    const parts: string[] = [];
    if (stats.imported > 0) parts.push(`${stats.imported} imported`);
    if (stats.reparsed > 0) parts.push(`${stats.reparsed} reparsed`);
    if (stats.duplicates > 0) parts.push(`${stats.duplicates} already known`);
    if (stats.unchanged > 0) parts.push(`${stats.unchanged} unchanged`);
    if (stats.waiting > 0) parts.push(`${stats.waiting} waiting for writes to settle`);
    if (stats.retrying > 0) parts.push(`${stats.retrying} waiting to retry`);
    if (stats.failed > 0) parts.push(`${stats.failed} failed`);
    return `[watch] Scan: ${filesLabel} — ${parts.length > 0 ? parts.join(', ') : 'nothing to do'}`;
  }

  private async considerFile(filePath: string, fileName: string, stats: ScanStats): Promise<void> {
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

    const previous = await this.options.store.getWatchedFile(filePath);
    const sameInput =
      previous !== undefined &&
      previous.size === size &&
      previous.mtimeMs === mtimeMs &&
      previous.uploadVersion === this.options.uploadVersion;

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
      const result = await importReplayFile({
        store: this.options.store,
        decoder: this.options.decoder,
        uploadVersion: this.options.uploadVersion,
        filePath,
        originalName: fileName,
        now: () => attemptedAt,
      });
      const watched: WatchedFileState = {
        path: filePath,
        fileName,
        size,
        mtimeMs,
        matchId: result.match.id,
        uploadVersion: this.options.uploadVersion,
        status: 'imported',
        error: null,
        attempts: 0,
        lastAttemptAt: attemptedAt,
      };
      await this.options.store.upsertWatchedFile(watched);
      if (result.reparsed) {
        stats.reparsed += 1;
        this.logger.log(`[watch] Reparsed ${fileName} with upload version ${this.options.uploadVersion}`);
      } else if (result.duplicate) {
        stats.duplicates += 1;
      } else {
        stats.imported += 1;
        this.logger.log(
          `[watch] Imported ${fileName} (${result.match.lobby.bots} bots, ${result.match.lobby.realPlayers} real players)`,
        );
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const watched: WatchedFileState = {
        path: filePath,
        fileName,
        size,
        mtimeMs,
        matchId: previous?.matchId ?? null,
        uploadVersion: this.options.uploadVersion,
        status: 'error',
        error: message,
        attempts,
        lastAttemptAt: attemptedAt,
      };
      await this.options.store.upsertWatchedFile(watched);
      stats.failed += 1;
      this.logger.warn(`[watch] Could not import ${fileName} (attempt ${attempts}): ${message}`);
    }
  }
}
