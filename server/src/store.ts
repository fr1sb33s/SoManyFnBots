import { existsSync } from 'node:fs';
import { mkdir, readFile, rename } from 'node:fs/promises';
import path from 'node:path';
import Database from 'better-sqlite3';
import { sortSummaries, summarizeOpponentEncounters, type OpponentEncounter } from './analyze.js';
import type {
  FavoritePlayer,
  FavoritePlayerRef,
  MatchDetail,
  MatchEliminator,
  MatchPlayer,
  MatchSummary,
  OpponentReport,
} from './types.js';

const SCHEMA_VERSION = 7;
const LEGACY_MIGRATION_KEY = 'legacy_matches_json_migrated';

const SUMMARY_COLUMNS = `
  id, imported_at, source_file, fingerprint, upload_version, played_at, started_at_utc, duration_ms,
  playlist_json, build_json, map, lobby_json, result_json, owner_json, eliminated_by_json,
  elimination_breakdown_json, device_breakdown_json, stats_json
`;

const SCHEMA_V4 = `
CREATE TABLE IF NOT EXISTS favorites (
  player_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL
);
`;

const SCHEMA_V3 = `
CREATE TABLE IF NOT EXISTS watch_files (
  path TEXT PRIMARY KEY,
  file_name TEXT NOT NULL,
  size INTEGER NOT NULL,
  mtime_ms INTEGER NOT NULL,
  match_id TEXT,
  upload_version INTEGER NOT NULL,
  status TEXT NOT NULL,
  error TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_attempt_at TEXT NOT NULL
);
`;

const SCHEMA_V1 = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS matches (
  id TEXT PRIMARY KEY,
  imported_at TEXT NOT NULL,
  source_file TEXT NOT NULL,
  fingerprint TEXT NOT NULL UNIQUE,
  played_at TEXT,
  started_at_utc TEXT,
  duration_ms INTEGER NOT NULL,
  playlist_json TEXT NOT NULL,
  build_json TEXT NOT NULL,
  map TEXT,
  lobby_json TEXT NOT NULL,
  result_json TEXT NOT NULL,
  owner_json TEXT NOT NULL,
  has_owner INTEGER NOT NULL,
  owner_team_index INTEGER,
  eliminated_by_json TEXT,
  stats_json TEXT NOT NULL,
  teams_json TEXT NOT NULL,
  eliminations_json TEXT,
  legacy_players INTEGER NOT NULL DEFAULT 0,
  parser_library_version TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_matches_played_at ON matches(played_at);

CREATE TABLE IF NOT EXISTS match_players (
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  player_key TEXT NOT NULL,
  name TEXT NOT NULL,
  is_bot INTEGER NOT NULL,
  is_replay_owner INTEGER NOT NULL,
  player_id TEXT,
  team_index INTEGER,
  data_json TEXT NOT NULL,
  PRIMARY KEY (match_id, position)
);

CREATE INDEX IF NOT EXISTS idx_match_players_player_id ON match_players(player_id);
CREATE INDEX IF NOT EXISTS idx_match_players_match ON match_players(match_id);
`;

export type WatchedFileStatus = 'imported' | 'error';

export interface WatchedFileState {
  path: string;
  fileName: string;
  size: number;
  mtimeMs: number;
  matchId: string | null;
  uploadVersion: number;
  status: WatchedFileStatus;
  error: string | null;
  attempts: number;
  lastAttemptAt: string;
}

interface WatchRow {
  path: string;
  file_name: string;
  size: number;
  mtime_ms: number;
  match_id: string | null;
  upload_version: number;
  status: string;
  error: string | null;
  attempts: number;
  last_attempt_at: string;
}

interface MatchRow {
  id: string;
  imported_at: string;
  source_file: string;
  fingerprint: string;
  upload_version: number;
  played_at: string | null;
  started_at_utc: string | null;
  duration_ms: number;
  playlist_json: string;
  build_json: string;
  map: string | null;
  lobby_json: string;
  result_json: string;
  owner_json: string;
  has_owner: number;
  owner_team_index: number | null;
  eliminated_by_json: string | null;
  elimination_breakdown_json: string | null;
  device_breakdown_json: string | null;
  stats_json: string;
  teams_json: string;
  eliminations_json: string | null;
  legacy_players: number;
  parser_library_version: string;
}

type SummaryRow = Pick<
  MatchRow,
  | 'id'
  | 'imported_at'
  | 'source_file'
  | 'fingerprint'
  | 'upload_version'
  | 'played_at'
  | 'started_at_utc'
  | 'duration_ms'
  | 'playlist_json'
  | 'build_json'
  | 'map'
  | 'lobby_json'
  | 'result_json'
  | 'owner_json'
  | 'eliminated_by_json'
  | 'elimination_breakdown_json'
  | 'device_breakdown_json'
  | 'stats_json'
>;

/**
 * SQLite-backed match library (data/so-many-fn-bots.db).
 *
 * Everything lives in one local database file: summary fields are columns,
 * nested objects are JSON columns, and tracked players are also normalised into
 * match_players for fast indexed queries (e.g. frequent opponents). The store
 * opens in WAL mode with foreign keys enabled; deletes cascade to players.
 *
 * On first start it imports a legacy data/matches.json (version 1) once, then
 * records a marker in the meta table so deleting matches never resurrects them.
 */
export class MatchStore {
  private db: Database.Database | null = null;
  private opponentCache: OpponentReport | null = null;
  private readonly legacyJsonPath: string;

  constructor(
    private readonly dbPath: string,
    legacyJsonPath?: string,
  ) {
    this.legacyJsonPath = legacyJsonPath ?? path.join(path.dirname(dbPath), 'matches.json');
  }

  /** Renames a pre-rename data/droplens.db (and WAL sidecars) to the new filename once. */
  private async migrateLegacyDatabaseFile(): Promise<void> {
    const legacyPath = path.join(path.dirname(this.dbPath), 'droplens.db');
    if (legacyPath === this.dbPath || existsSync(this.dbPath) || !existsSync(legacyPath)) return;
    await rename(legacyPath, this.dbPath);
    for (const suffix of ['-wal', '-shm']) {
      const legacySidecar = `${legacyPath}${suffix}`;
      if (existsSync(legacySidecar)) {
        await rename(legacySidecar, `${this.dbPath}${suffix}`).catch(() => undefined);
      }
    }
    console.log(`[smfb] Renamed legacy ${legacyPath} to ${this.dbPath}.`);
  }

  async init(): Promise<void> {
    await mkdir(path.dirname(this.dbPath), { recursive: true });
    await this.migrateLegacyDatabaseFile();
    const db = new Database(this.dbPath);
    this.db = db;
    try {
      db.pragma('journal_mode = WAL');
      db.pragma('synchronous = NORMAL');
      db.pragma('foreign_keys = ON');
      db.pragma('busy_timeout = 5000');
      this.migrateSchema();
      await this.importLegacyJson();
    } catch (error) {
      db.close();
      this.db = null;
      throw error;
    }
  }

  close(): void {
    if (this.db) {
      this.db.close();
      this.db = null;
    }
  }

  private requireDb(): Database.Database {
    if (!this.db) throw new Error('MatchStore has not been initialised.');
    return this.db;
  }

  private migrateSchema(): void {
    const db = this.requireDb();
    const version = Number(db.pragma('user_version', { simple: true }) ?? 0);
    if (version > SCHEMA_VERSION) {
      throw new Error(
        `This library uses SQLite schema v${version}, but this So Many Fn Bots build only understands v${SCHEMA_VERSION}. Upgrade So Many Fn Bots or move the database aside.`,
      );
    }
    if (version < SCHEMA_VERSION) {
      const migrate = db.transaction(() => {
        if (version < 1) db.exec(SCHEMA_V1);
        // v2: remember which upload/analysis version decoded each record.
        if (version < 2) db.exec('ALTER TABLE matches ADD COLUMN upload_version INTEGER NOT NULL DEFAULT 0');
        // v3: persist watched-folder file state for automatic re-imports.
        if (version < 3) db.exec(SCHEMA_V3);
        // v4: user-managed favorite player IDs to flag in matches.
        if (version < 4) db.exec(SCHEMA_V4);
        // v5: per-match elimination split by victim kind for owner and teammates.
        if (version < 5) db.exec('ALTER TABLE matches ADD COLUMN elimination_breakdown_json TEXT');
        // v6: device breakdown (console/PC/mobile) for match cards.
        if (version < 6) db.exec('ALTER TABLE matches ADD COLUMN opponent_devices_json TEXT');
        // v7: counts now include the owner and teammates; rename the column and
        // clear old opponent-only values so they refresh when the match reparses.
        if (version < 7) {
          db.exec('ALTER TABLE matches RENAME COLUMN opponent_devices_json TO device_breakdown_json');
          db.exec('UPDATE matches SET device_breakdown_json = NULL');
        }
        db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
      });
      migrate();
    }
  }

  private async importLegacyJson(): Promise<void> {
    const db = this.requireDb();
    const alreadyDone = db.prepare('SELECT 1 FROM meta WHERE key = ?').get(LEGACY_MIGRATION_KEY);
    if (alreadyDone) return;

    let legacyMatches: unknown[] = [];
    if (existsSync(this.legacyJsonPath)) {
      try {
        const raw = await readFile(this.legacyJsonPath, 'utf8');
        const parsed = JSON.parse(raw) as { version?: unknown; matches?: unknown };
        if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.matches)) {
          throw new Error('Unrecognised matches.json format');
        }
        legacyMatches = parsed.matches;
      } catch (error) {
        throw new Error(
          `Could not import legacy ${this.legacyJsonPath}: ${
            error instanceof Error ? error.message : String(error)
          }. Move the file aside to start with a fresh library.`,
        );
      }
    }

    const migrate = db.transaction((entries: unknown[]) => {
      let imported = 0;
      const exists = db.prepare('SELECT 1 FROM matches WHERE id = ?');
      for (const entry of entries) {
        if (!entry || typeof entry !== 'object') continue;
        const id = (entry as { id?: unknown }).id;
        if (typeof id !== 'string') continue;
        if (exists.get(id)) continue;
        try {
          this.insertMatch(entry as MatchDetail);
        } catch (error) {
          throw new Error(
            `Could not import legacy match ${id}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        imported += 1;
      }
      db.prepare(
        'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      ).run(LEGACY_MIGRATION_KEY, '1');
      return imported;
    });

    const imported = migrate(legacyMatches);
    if (imported > 0) {
      console.log(`[smfb] Migrated ${imported} matches from legacy matches.json into SQLite.`);
    }
  }

  private insertMatch(detail: MatchDetail): void {
    const db = this.requireDb();
    this.opponentCache = null;
    const players: MatchPlayer[] = Array.isArray(detail.players) ? detail.players : [];
    const hasEliminatedBy = Object.prototype.hasOwnProperty.call(detail, 'eliminatedBy');
    const hasEliminations = Object.prototype.hasOwnProperty.call(detail, 'eliminations');
    const hasEliminationBreakdown = detail.eliminationBreakdown !== undefined;
    const hasDeviceBreakdown = detail.deviceBreakdown !== undefined;
    const legacyPlayers = players.some(
      (player) => player && !player.isBot && !player.isReplayOwner && !('playerId' in player),
    )
      ? 1
      : 0;

    db.prepare(
      `INSERT INTO matches (
        id, imported_at, source_file, fingerprint, upload_version, played_at, started_at_utc, duration_ms,
        playlist_json, build_json, map, lobby_json, result_json, owner_json, has_owner,
        owner_team_index, eliminated_by_json, elimination_breakdown_json, device_breakdown_json, stats_json,
        teams_json, eliminations_json, legacy_players, parser_library_version
      ) VALUES (
        @id, @importedAt, @sourceFile, @fingerprint, @uploadVersion, @playedAt, @startedAtUtc, @durationMs,
        @playlistJson, @buildJson, @map, @lobbyJson, @resultJson, @ownerJson, @hasOwner,
        @ownerTeamIndex, @eliminatedByJson, @eliminationBreakdownJson, @deviceBreakdownJson, @statsJson,
        @teamsJson, @eliminationsJson, @legacyPlayers, @parserLibraryVersion
      )`,
    ).run({
      id: detail.id,
      importedAt: detail.importedAt,
      sourceFile: detail.sourceFile,
      fingerprint: detail.fingerprint,
      uploadVersion: detail.uploadVersion ?? 0,
      playedAt: detail.playedAt ?? null,
      startedAtUtc: detail.startedAtUtc ?? null,
      durationMs: detail.durationMs ?? 0,
      playlistJson: JSON.stringify(detail.playlist ?? null),
      buildJson: JSON.stringify(detail.build ?? null),
      map: detail.map ?? null,
      lobbyJson: JSON.stringify(detail.lobby ?? null),
      resultJson: JSON.stringify(detail.result ?? null),
      ownerJson: JSON.stringify(detail.owner ?? null),
      hasOwner: detail.owner ? 1 : 0,
      ownerTeamIndex: detail.owner?.teamIndex ?? null,
      eliminatedByJson: hasEliminatedBy ? JSON.stringify(detail.eliminatedBy ?? null) : null,
      eliminationBreakdownJson: hasEliminationBreakdown
        ? JSON.stringify(detail.eliminationBreakdown ?? null)
        : null,
      deviceBreakdownJson: hasDeviceBreakdown
        ? JSON.stringify(detail.deviceBreakdown ?? null)
        : null,
      statsJson: JSON.stringify(detail.stats ?? null),
      teamsJson: JSON.stringify(detail.teams ?? []),
      eliminationsJson: hasEliminations ? JSON.stringify(detail.eliminations ?? []) : null,
      legacyPlayers,
      parserLibraryVersion: detail.parserLibraryVersion ?? 'unknown',
    });

    const insertPlayer = db.prepare(
      `INSERT INTO match_players (
        match_id, position, player_key, name, is_bot, is_replay_owner, player_id, team_index, data_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    players.forEach((player, position) => {
      const rawPlayerId = (player as MatchPlayer & { playerId?: string | null }).playerId;
      const playerId =
        !player.isBot && typeof rawPlayerId === 'string' && rawPlayerId.trim() ? rawPlayerId.trim() : null;
      insertPlayer.run(
        detail.id,
        position,
        player.id ?? `idx:${position}`,
        player.name ?? '',
        player.isBot ? 1 : 0,
        player.isReplayOwner ? 1 : 0,
        playerId,
        player.teamIndex ?? null,
        JSON.stringify(player),
      );
    });
  }

  private rowToSummary(row: SummaryRow): MatchSummary {
    return {
      id: row.id,
      importedAt: row.imported_at,
      sourceFile: row.source_file,
      fingerprint: row.fingerprint,
      uploadVersion: row.upload_version,
      playedAt: row.played_at,
      startedAtUtc: row.started_at_utc,
      durationMs: row.duration_ms,
      playlist: JSON.parse(row.playlist_json),
      build: JSON.parse(row.build_json),
      map: row.map,
      lobby: JSON.parse(row.lobby_json),
      result: JSON.parse(row.result_json),
      owner: JSON.parse(row.owner_json),
      ...(row.eliminated_by_json !== null
        ? { eliminatedBy: JSON.parse(row.eliminated_by_json) as MatchEliminator | null }
        : {}),
      ...(row.elimination_breakdown_json !== null
        ? { eliminationBreakdown: JSON.parse(row.elimination_breakdown_json) }
        : {}),
      ...(row.device_breakdown_json !== null
        ? { deviceBreakdown: JSON.parse(row.device_breakdown_json) }
        : {}),
      stats: JSON.parse(row.stats_json),
    } as MatchSummary;
  }

  private rowToDetail(row: MatchRow, players: MatchPlayer[]): MatchDetail {
    const summary = this.rowToSummary(row);
    return {
      ...summary,
      players,
      teams: JSON.parse(row.teams_json),
      ...(row.eliminations_json !== null ? { eliminations: JSON.parse(row.eliminations_json) } : {}),
      parserLibraryVersion: row.parser_library_version,
    } as MatchDetail;
  }

  private favoriteRefsByMatch(): Map<string, FavoritePlayerRef[]> {
    const db = this.requireDb();
    const rows = db
      .prepare(
        `SELECT DISTINCT p.match_id AS matchId, f.player_id AS playerId, f.name AS name
         FROM match_players p
         JOIN favorites f ON f.player_id = p.player_id
         WHERE p.is_bot = 0
         ORDER BY f.name COLLATE NOCASE, f.player_id`,
      )
      .all() as Array<{ matchId: string; playerId: string; name: string }>;
    const byMatch = new Map<string, FavoritePlayerRef[]>();
    for (const row of rows) {
      const refs = byMatch.get(row.matchId) ?? [];
      refs.push({ playerId: row.playerId, name: row.name });
      byMatch.set(row.matchId, refs);
    }
    return byMatch;
  }

  list(): MatchSummary[] {
    const db = this.requireDb();
    const rows = db.prepare(`SELECT ${SUMMARY_COLUMNS} FROM matches`).all() as SummaryRow[];
    const hits = this.favoriteRefsByMatch();
    return sortSummaries(
      rows.map((row) => {
        const summary = this.rowToSummary(row);
        const refs = hits.get(summary.id);
        if (refs && refs.length > 0) summary.favoritePlayers = refs;
        return summary;
      }),
    );
  }

  get(id: string): MatchDetail | undefined {
    const db = this.requireDb();
    const row = db.prepare('SELECT * FROM matches WHERE id = ?').get(id) as MatchRow | undefined;
    if (!row) return undefined;
    const playerRows = db
      .prepare('SELECT data_json FROM match_players WHERE match_id = ? ORDER BY position')
      .all(id) as Array<{ data_json: string }>;
    const players = playerRows.map((playerRow) => JSON.parse(playerRow.data_json) as MatchPlayer);
    const detail = this.rowToDetail(row, players);
    const refs = db
      .prepare(
        `SELECT DISTINCT f.player_id AS playerId, f.name AS name
         FROM match_players p
         JOIN favorites f ON f.player_id = p.player_id
         WHERE p.match_id = ? AND p.is_bot = 0
         ORDER BY f.name COLLATE NOCASE, f.player_id`,
      )
      .all(id) as FavoritePlayerRef[];
    if (refs.length > 0) detail.favoritePlayers = refs;
    return detail;
  }

  findByFingerprint(fingerprint: string): MatchDetail | undefined {
    const db = this.requireDb();
    const row = db.prepare('SELECT id FROM matches WHERE fingerprint = ?').get(fingerprint) as
      | { id: string }
      | undefined;
    return row ? this.get(row.id) : undefined;
  }

  /** All stored match details (including players), for maintenance/tests. */
  listDetails(): MatchDetail[] {
    const db = this.requireDb();
    const rows = db.prepare('SELECT * FROM matches ORDER BY rowid').all() as MatchRow[];
    const playerRows = db
      .prepare('SELECT match_id, data_json FROM match_players ORDER BY match_id, position')
      .all() as Array<{ match_id: string; data_json: string }>;
    const byMatch = new Map<string, MatchPlayer[]>();
    for (const playerRow of playerRows) {
      const list = byMatch.get(playerRow.match_id) ?? [];
      list.push(JSON.parse(playerRow.data_json) as MatchPlayer);
      byMatch.set(playerRow.match_id, list);
    }
    const hits = this.favoriteRefsByMatch();
    return rows.map((row) => {
      const detail = this.rowToDetail(row, byMatch.get(row.id) ?? []);
      const refs = hits.get(row.id);
      if (refs && refs.length > 0) detail.favoritePlayers = refs;
      return detail;
    });
  }

  /**
   * Frequent real-player opponents via SQL over the indexed match_players
   * table, then the same aggregation rules as summarizeOpponents().
   */
  opponentReport(): OpponentReport {
    if (this.opponentCache) return this.opponentCache;
    const db = this.requireDb();
    const counts = db
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN legacy_players = 0 THEN 1 ELSE 0 END), 0) AS analyzed,
           COALESCE(SUM(CASE WHEN legacy_players = 1 THEN 1 ELSE 0 END), 0) AS legacy
         FROM matches
         WHERE has_owner = 1`,
      )
      .get() as { analyzed: number; legacy: number };

    const encounters = db
      .prepare(
        `SELECT matchId, playedAt, importedAt, playerId, name FROM (
           SELECT
             m.id AS matchId,
             m.played_at AS playedAt,
             m.imported_at AS importedAt,
             p.player_id AS playerId,
             p.name AS name,
             ROW_NUMBER() OVER (PARTITION BY m.id, p.player_id ORDER BY p.position) AS rn
           FROM matches m
           JOIN match_players p ON p.match_id = m.id
           WHERE m.has_owner = 1
             AND m.legacy_players = 0
             AND p.is_bot = 0
             AND p.is_replay_owner = 0
             AND p.player_id IS NOT NULL
             AND (m.owner_team_index IS NULL OR p.team_index IS NULL OR p.team_index <> m.owner_team_index)
         )
         WHERE rn = 1
         ORDER BY COALESCE(playedAt, importedAt), matchId, playerId`,
      )
      .all() as OpponentEncounter[];

    this.opponentCache = summarizeOpponentEncounters(encounters, counts.analyzed, counts.legacy);
    return this.opponentCache;
  }

  getWatchedFile(filePath: string): WatchedFileState | undefined {
    const db = this.requireDb();
    const row = db.prepare('SELECT * FROM watch_files WHERE path = ?').get(filePath) as WatchRow | undefined;
    if (!row) return undefined;
    return {
      path: row.path,
      fileName: row.file_name,
      size: row.size,
      mtimeMs: row.mtime_ms,
      matchId: row.match_id,
      uploadVersion: row.upload_version,
      status: row.status === 'error' ? 'error' : 'imported',
      error: row.error,
      attempts: row.attempts,
      lastAttemptAt: row.last_attempt_at,
    };
  }

  upsertWatchedFile(state: WatchedFileState): void {
    const db = this.requireDb();
    db.prepare(
      `INSERT INTO watch_files (
        path, file_name, size, mtime_ms, match_id, upload_version, status, error, attempts, last_attempt_at
      ) VALUES (
        @path, @fileName, @size, @mtimeMs, @matchId, @uploadVersion, @status, @error, @attempts, @lastAttemptAt
      )
      ON CONFLICT(path) DO UPDATE SET
        file_name = excluded.file_name,
        size = excluded.size,
        mtime_ms = excluded.mtime_ms,
        match_id = excluded.match_id,
        upload_version = excluded.upload_version,
        status = excluded.status,
        error = excluded.error,
        attempts = excluded.attempts,
        last_attempt_at = excluded.last_attempt_at`,
    ).run({
      path: state.path,
      fileName: state.fileName,
      size: state.size,
      mtimeMs: state.mtimeMs,
      matchId: state.matchId,
      uploadVersion: state.uploadVersion,
      status: state.status,
      error: state.error,
      attempts: state.attempts,
      lastAttemptAt: state.lastAttemptAt,
    });
  }

  listFavorites(): FavoritePlayer[] {
    const db = this.requireDb();
    const favorites = db
      .prepare('SELECT player_id, name, created_at FROM favorites ORDER BY created_at, player_id')
      .all() as Array<{ player_id: string; name: string; created_at: string }>;
    const appearances = db.prepare(
      `SELECT DISTINCT m.id AS id, m.played_at AS playedAt, m.imported_at AS importedAt
       FROM match_players p
       JOIN matches m ON m.id = p.match_id
       WHERE p.player_id = ? AND p.is_bot = 0
       ORDER BY COALESCE(m.played_at, m.imported_at) DESC, m.id DESC`,
    );
    return favorites.map((row) => {
      const apps = appearances.all(row.player_id) as Array<{
        id: string;
        playedAt: string | null;
        importedAt: string;
      }>;
      const last = apps[0];
      return {
        playerId: row.player_id,
        name: row.name,
        createdAt: row.created_at,
        matches: apps.length,
        lastSeen: last ? (last.playedAt ?? last.importedAt) : null,
        lastMatchId: last?.id ?? null,
      };
    });
  }

  addFavorite(playerId: string, name: string): { favorite: FavoritePlayer; created: boolean } {
    const db = this.requireDb();
    const normalizedId = playerId.trim();
    const normalizedName = name.trim();
    if (!normalizedId || !normalizedName) {
      throw new Error('A player ID and username are required.');
    }
    const existing = db.prepare('SELECT created_at FROM favorites WHERE player_id = ?').get(normalizedId) as
      | { created_at: string }
      | undefined;
    const createdAt = existing?.created_at ?? new Date().toISOString();
    db.prepare(
      `INSERT INTO favorites (player_id, name, created_at) VALUES (?, ?, ?)
       ON CONFLICT(player_id) DO UPDATE SET name = excluded.name`,
    ).run(normalizedId, normalizedName, createdAt);
    const favorite = this.listFavorites().find((entry) => entry.playerId === normalizedId);
    if (!favorite) throw new Error('Could not save favorite.');
    return { favorite, created: !existing };
  }

  removeFavorite(playerId: string): boolean {
    const db = this.requireDb();
    const result = db.prepare('DELETE FROM favorites WHERE player_id = ?').run(playerId);
    return result.changes > 0;
  }

  async add(detail: MatchDetail): Promise<void> {
    this.requireDb();
    const insert = this.db!.transaction(() => this.insertMatch(detail));
    insert();
  }

  /** Atomically replaces an existing record (used when a stale upload is reparsed). */
  async replace(existingId: string, detail: MatchDetail): Promise<void> {
    const db = this.requireDb();
    const replace = db.transaction(() => {
      db.prepare('DELETE FROM matches WHERE id = ?').run(existingId);
      this.insertMatch(detail);
    });
    replace();
  }

  async remove(id: string): Promise<boolean> {
    const db = this.requireDb();
    const result = db.prepare('DELETE FROM matches WHERE id = ?').run(id);
    if (result.changes > 0) this.opponentCache = null;
    return result.changes > 0;
  }
}
