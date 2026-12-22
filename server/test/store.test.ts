import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { buildMatch, toSummary } from '../src/analyze.js';
import { MatchStore } from '../src/store.js';
import type { MatchDetail } from '../src/types.js';
import { makeElimination, makeRawPayload } from './helpers.js';

const meta = { sourceFile: 'match.replay', fileHash: 'abc123', now: '2026-01-16T10:00:00.000Z', uploadVersion: 1 };

async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'smfb-store-'));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function newDetail(overrides: Parameters<typeof makeRawPayload>[0] = {}): MatchDetail {
  return buildMatch(makeRawPayload(overrides), meta);
}

describe('MatchStore (SQLite)', () => {
  it('stores full match details in SQLite and reloads them after reopen', async () => {
    await withTempDir(async (dir) => {
      const dbPath = path.join(dir, 'so-many-fn-bots.db');
      const detail = newDetail({ eliminations: [makeElimination({ eliminatedId: 'RIVAL' })] });

      const first = new MatchStore(dbPath);
      await first.init();
      await first.add(detail);
      first.close();

      const second = new MatchStore(dbPath);
      await second.init();
      expect(second.list()).toEqual([toSummary(detail)]);
      expect(second.get(detail.id)).toEqual(detail);
      expect(second.list()[0].deviceBreakdown).toEqual({ console: 0, pc: 3, mobile: 0 });
      expect(second.findByFingerprint(detail.fingerprint)?.id).toBe(detail.id);
      expect(second.listDetails()).toHaveLength(1);
      expect(second.opponentReport().opponents.map((o) => o.playerId)).toEqual(['RIVAL']);

      await second.remove(detail.id);
      expect(second.get(detail.id)).toBeUndefined();
      expect(second.list()).toEqual([]);
      second.close();
    });
  });

  it('renames a pre-rename droplens.db (and its data) to the new database filename on init', async () => {
    await withTempDir(async (dir) => {
      const legacyPath = path.join(dir, 'droplens.db');
      const newPath = path.join(dir, 'so-many-fn-bots.db');
      const detail = newDetail();

      const oldStore = new MatchStore(legacyPath);
      await oldStore.init();
      await oldStore.add(detail);
      oldStore.close();
      expect(existsSync(legacyPath)).toBe(true);

      const renamed = new MatchStore(newPath);
      await renamed.init();
      expect(existsSync(legacyPath)).toBe(false);
      expect(existsSync(newPath)).toBe(true);
      expect(renamed.list().map((m) => m.id)).toEqual([detail.id]);
      expect(renamed.get(detail.id)).toEqual(detail);
      renamed.close();
    });
  });

  it('migrates a legacy matches.json once, preserving old record shapes and not resurrecting deleted matches', async () => {
    await withTempDir(async (dir) => {
      const legacy = newDetail();
      // Simulate a pre-player-ID, pre-eliminations match record.
      for (const player of legacy.players) {
        delete (player as unknown as Record<string, unknown>).playerId;
      }
      delete (legacy as unknown as Record<string, unknown>).eliminatedBy;
      delete (legacy as unknown as Record<string, unknown>).eliminations;
      delete (legacy as unknown as Record<string, unknown>).uploadVersion;
      delete (legacy as unknown as Record<string, unknown>).eliminationBreakdown;
      delete (legacy as unknown as Record<string, unknown>).deviceBreakdown;

      const legacyPath = path.join(dir, 'matches.json');
      const legacyRaw = JSON.stringify({ version: 1, matches: [legacy] }, null, 2);
      await writeFile(legacyPath, legacyRaw, 'utf8');

      const dbPath = path.join(dir, 'so-many-fn-bots.db');
      const first = new MatchStore(dbPath);
      await first.init();
      expect(first.list().map((m) => m.id)).toEqual([legacy.id]);

      const migrated = first.get(legacy.id)!;
      expect(migrated).toEqual({ ...legacy, uploadVersion: 0 });
      expect('eliminatedBy' in migrated).toBe(false);
      expect('eliminations' in migrated).toBe(false);
      expect('deviceBreakdown' in migrated).toBe(false);
      expect('playerId' in migrated.players[0]).toBe(false);
      expect(first.opponentReport()).toEqual({ opponents: [], analyzedMatches: 0, legacyMatches: 1 });

      // The legacy file is left untouched as a backup.
      expect(await readFile(legacyPath, 'utf8')).toBe(legacyRaw);

      // Deleting the migrated match must not re-import it on the next start.
      await first.remove(legacy.id);
      first.close();

      const second = new MatchStore(dbPath);
      await second.init();
      expect(second.list()).toEqual([]);
      expect(second.opponentReport()).toEqual({ opponents: [], analyzedMatches: 0, legacyMatches: 0 });
      second.close();
    });
  });


  it('migrates an existing schema v1 SQLite library by adding upload_version = 0', async () => {
    await withTempDir(async (dir) => {
      const dbPath = path.join(dir, 'so-many-fn-bots.db');
      const v1 = new Database(dbPath);
      v1.exec(`
        CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE matches (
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
        CREATE TABLE match_players (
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
        PRAGMA user_version = 1;
      `);
      v1.prepare(
        `INSERT INTO matches (
          id, imported_at, source_file, fingerprint, played_at, started_at_utc, duration_ms,
          playlist_json, build_json, map, lobby_json, result_json, owner_json, has_owner,
          owner_team_index, eliminated_by_json, stats_json, teams_json, eliminations_json,
          legacy_players, parser_library_version
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        'm_v1',
        '2026-01-01T00:00:00.000Z',
        'old.replay',
        'session:v1',
        null,
        null,
        1000,
        JSON.stringify({ raw: 'Playlist_DefaultSolo', label: 'Battle Royale · Solo', mode: 'Battle Royale', teamSize: 'Solo' }),
        JSON.stringify({ branch: null, release: null, platform: null, ue4Version: 0, ue5Version: 0 }),
        null,
        JSON.stringify({ tracked: 0, realPlayers: 0, bots: 0, botShare: 0, npcs: 0, overflow: 0, declaredMaxPlayers: null, declaredBots: null }),
        JSON.stringify({ placement: null, eliminations: null, victory: false }),
        JSON.stringify(null),
        0,
        null,
        null,
        JSON.stringify(null),
        JSON.stringify([]),
        null,
        0,
        '1.0.0.0',
      );
      v1.close();

      const store = new MatchStore(dbPath);
      await store.init();
      const migrated = store.get('m_v1')!;
      expect(migrated.uploadVersion).toBe(0);
      expect(migrated.sourceFile).toBe('old.replay');
      expect(migrated.players).toEqual([]);
      store.close();

      const check = new Database(dbPath);
      expect(Number(check.pragma('user_version', { simple: true }))).toBe(7);
      const columns = check.prepare('PRAGMA table_info(matches)').all() as Array<{ name: string }>;
      expect(columns.some((column) => column.name === 'upload_version')).toBe(true);
      expect(columns.some((column) => column.name === 'elimination_breakdown_json')).toBe(true);
      expect(columns.some((column) => column.name === 'device_breakdown_json')).toBe(true);
      const tables = check
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all() as Array<{ name: string }>;
      expect(tables.map((table) => table.name)).toEqual(expect.arrayContaining(['watch_files', 'favorites']));
      check.close();
    });
  });

  it('migrates schema v6 by renaming the old opponent-only column and clearing its stale values', async () => {
    await withTempDir(async (dir) => {
      const dbPath = path.join(dir, 'so-many-fn-bots.db');
      const initial = new MatchStore(dbPath);
      await initial.init();
      const detail = newDetail();
      await initial.add(detail);
      initial.close();

      // Simulate a schema v6 library with an opponent-only breakdown.
      const legacy = new Database(dbPath);
      legacy.exec('ALTER TABLE matches RENAME COLUMN device_breakdown_json TO opponent_devices_json');
      legacy.exec(`UPDATE matches SET opponent_devices_json = '{"console":0,"pc":1,"mobile":0}'`);
      legacy.exec('PRAGMA user_version = 6');
      legacy.close();

      const migrated = new MatchStore(dbPath);
      await migrated.init();
      const summary = migrated.list()[0];
      expect(summary.deviceBreakdown).toBeUndefined();
      expect(migrated.get(detail.id)?.deviceBreakdown).toBeUndefined();
      migrated.close();

      const check = new Database(dbPath);
      expect(Number(check.pragma('user_version', { simple: true }))).toBe(7);
      const columns = check.prepare('PRAGMA table_info(matches)').all() as Array<{ name: string }>;
      expect(columns.some((column) => column.name === 'device_breakdown_json')).toBe(true);
      expect(columns.some((column) => column.name === 'opponent_devices_json')).toBe(false);
      check.close();
    });
  });

  it('refuses to start when a legacy matches.json is malformed', async () => {
    await withTempDir(async (dir) => {
      await writeFile(path.join(dir, 'matches.json'), '{not valid json', 'utf8');
      const store = new MatchStore(path.join(dir, 'so-many-fn-bots.db'));
      await expect(store.init()).rejects.toThrow(/Could not import legacy/);
    });
  });
});
