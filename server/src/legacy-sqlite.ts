import { existsSync } from 'node:fs';
import Database from 'better-sqlite3';
import type {
  BuildInfo,
  LobbyBreakdown,
  MatchDetail,
  MatchElimination,
  MatchEliminator,
  MatchPlayer,
  MatchResult,
  MatchSummary,
  MatchTeam,
  OwnerSummary,
  PlaylistInfo,
  RawStats,
} from './types.js';

export interface LegacyFavorite {
  playerId: string;
  name: string;
  createdAt: string;
}

export interface LegacyWatchedFile {
  path: string;
  fileName: string;
  size: number;
  mtimeMs: number;
  matchId: string | null;
  uploadVersion: number;
  status: 'imported' | 'error';
  error: string | null;
  attempts: number;
  lastAttemptAt: string;
}

export interface LegacySqliteLibrary {
  matches: MatchDetail[];
  favorites: LegacyFavorite[];
  watchedFiles: LegacyWatchedFile[];
}

function parseJson<T>(value: unknown): T {
  return JSON.parse(String(value)) as T;
}

function legacyRowToDetail(
  row: Record<string, unknown>,
  columns: Set<string>,
  players: MatchPlayer[],
): MatchDetail {
  const summary = {
    id: String(row.id),
    importedAt: String(row.imported_at),
    sourceFile: String(row.source_file),
    fingerprint: String(row.fingerprint),
    uploadVersion: columns.has('upload_version') ? Number(row.upload_version ?? 0) : 0,
    playedAt: (row.played_at as string | null) ?? null,
    startedAtUtc: (row.started_at_utc as string | null) ?? null,
    durationMs: Number(row.duration_ms ?? 0),
    playlist: parseJson<PlaylistInfo>(row.playlist_json),
    build: parseJson<BuildInfo>(row.build_json),
    map: (row.map as string | null) ?? null,
    lobby: parseJson<LobbyBreakdown>(row.lobby_json),
    result: parseJson<MatchResult>(row.result_json),
    owner: parseJson<OwnerSummary | null>(row.owner_json),
    stats: parseJson<RawStats | null>(row.stats_json),
  } as MatchSummary;

  if (
    columns.has('eliminated_by_json') &&
    row.eliminated_by_json !== null &&
    row.eliminated_by_json !== undefined
  ) {
    summary.eliminatedBy = parseJson<MatchEliminator | null>(row.eliminated_by_json);
  }
  if (
    columns.has('elimination_breakdown_json') &&
    row.elimination_breakdown_json !== null &&
    row.elimination_breakdown_json !== undefined
  ) {
    summary.eliminationBreakdown = parseJson(row.elimination_breakdown_json);
  }
  if (
    columns.has('device_breakdown_json') &&
    row.device_breakdown_json !== null &&
    row.device_breakdown_json !== undefined
  ) {
    summary.deviceBreakdown = parseJson(row.device_breakdown_json);
  }

  const detail = {
    ...summary,
    players,
    teams: parseJson<MatchTeam[]>(row.teams_json),
    parserLibraryVersion: String(row.parser_library_version ?? 'unknown'),
  } as MatchDetail;
  if (
    columns.has('eliminations_json') &&
    row.eliminations_json !== null &&
    row.eliminations_json !== undefined
  ) {
    detail.eliminations = parseJson<MatchElimination[]>(row.eliminations_json);
  }
  return detail;
}

/**
 * Reads a pre-DynamoDB So Many Fn Bots SQLite library (including older schema
 * versions where some optional columns/tables did not exist yet) without
 * modifying the file. The caller imports the result into DynamoDB once.
 */
export function readLegacySqliteLibrary(dbPath: string): LegacySqliteLibrary {
  if (!existsSync(dbPath)) {
    return { matches: [], favorites: [], watchedFiles: [] };
  }

  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    const tables = new Set(
      (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map(
        (row) => row.name,
      ),
    );

    const matches: MatchDetail[] = [];
    if (tables.has('matches')) {
      const columns = new Set(
        (db.prepare('PRAGMA table_info(matches)').all() as Array<{ name: string }>).map((column) => column.name),
      );
      const playersByMatch = new Map<string, MatchPlayer[]>();
      if (tables.has('match_players')) {
        const playerRows = db
          .prepare('SELECT match_id, data_json FROM match_players ORDER BY match_id, position')
          .all() as Array<{ match_id: string; data_json: string }>;
        for (const playerRow of playerRows) {
          const list = playersByMatch.get(playerRow.match_id) ?? [];
          list.push(JSON.parse(playerRow.data_json) as MatchPlayer);
          playersByMatch.set(playerRow.match_id, list);
        }
      }
      const rows = db.prepare('SELECT * FROM matches ORDER BY rowid').all() as Array<Record<string, unknown>>;
      for (const row of rows) {
        matches.push(legacyRowToDetail(row, columns, playersByMatch.get(String(row.id)) ?? []));
      }
    }

    const favorites: LegacyFavorite[] = tables.has('favorites')
      ? (
          db
            .prepare('SELECT player_id, name, created_at FROM favorites ORDER BY created_at, player_id')
            .all() as Array<{ player_id: string; name: string; created_at: string }>
        ).map((row) => ({ playerId: row.player_id, name: row.name, createdAt: row.created_at }))
      : [];

    const watchedFiles: LegacyWatchedFile[] = tables.has('watch_files')
      ? (
          db
            .prepare(
              `SELECT path, file_name, size, mtime_ms, match_id, upload_version, status, error, attempts, last_attempt_at
               FROM watch_files ORDER BY path`,
            )
            .all() as Array<{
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
          }>
        ).map((row) => ({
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
        }))
      : [];

    return { matches, favorites, watchedFiles };
  } finally {
    db.close();
  }
}
