import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildMatch, toSummary } from '../src/analyze.js';
import { MatchStore } from '../src/store.js';
import type { MatchDetail } from '../src/types.js';
import { TestDynamo } from './dynamo-helper.js';
import { makeElimination, makeRawPayload } from './helpers.js';

const meta = { sourceFile: 'match.replay', fileHash: 'abc123', now: '2026-01-16T10:00:00.000Z', uploadVersion: 1 };
const dynamo = new TestDynamo();

beforeAll(async () => {
  await dynamo.start();
});

afterAll(async () => {
  await dynamo.stop();
});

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

function sqlJson(detail: MatchDetail, field: 'eliminatedBy' | 'eliminationBreakdown' | 'deviceBreakdown' | 'eliminations') {
  if (!Object.prototype.hasOwnProperty.call(detail, field)) return null;
  return JSON.stringify((detail as unknown as Record<string, unknown>)[field]);
}

function writeLegacySqliteDb(dbPath: string, detail: MatchDetail): void {
  const db = new Database(dbPath);
  try {
    db.exec(`
      CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE matches (
        id TEXT PRIMARY KEY,
        imported_at TEXT NOT NULL,
        source_file TEXT NOT NULL,
        fingerprint TEXT NOT NULL UNIQUE,
        upload_version INTEGER NOT NULL DEFAULT 0,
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
        elimination_breakdown_json TEXT,
        device_breakdown_json TEXT,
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
      CREATE TABLE favorites (player_id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE watch_files (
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
    `);

    db.prepare(
      `INSERT INTO matches (
        id, imported_at, source_file, fingerprint, upload_version, played_at, started_at_utc, duration_ms,
        playlist_json, build_json, map, lobby_json, result_json, owner_json, has_owner,
        owner_team_index, eliminated_by_json, elimination_breakdown_json, device_breakdown_json, stats_json,
        teams_json, eliminations_json, legacy_players, parser_library_version
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      detail.id,
      detail.importedAt,
      detail.sourceFile,
      detail.fingerprint,
      detail.uploadVersion ?? 0,
      detail.playedAt,
      detail.startedAtUtc,
      detail.durationMs,
      JSON.stringify(detail.playlist),
      JSON.stringify(detail.build),
      detail.map,
      JSON.stringify(detail.lobby),
      JSON.stringify(detail.result),
      JSON.stringify(detail.owner),
      detail.owner ? 1 : 0,
      detail.owner?.teamIndex ?? null,
      sqlJson(detail, 'eliminatedBy'),
      sqlJson(detail, 'eliminationBreakdown'),
      sqlJson(detail, 'deviceBreakdown'),
      JSON.stringify(detail.stats),
      JSON.stringify(detail.teams),
      sqlJson(detail, 'eliminations'),
      detail.players.some((player) => !player.isBot && !player.isReplayOwner && !('playerId' in player)) ? 1 : 0,
      detail.parserLibraryVersion,
    );

    const insertPlayer = db.prepare(
      `INSERT INTO match_players (
        match_id, position, player_key, name, is_bot, is_replay_owner, player_id, team_index, data_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    detail.players.forEach((player, position) => {
      insertPlayer.run(
        detail.id,
        position,
        player.id,
        player.name,
        player.isBot ? 1 : 0,
        player.isReplayOwner ? 1 : 0,
        player.playerId ?? null,
        player.teamIndex ?? null,
        JSON.stringify(player),
      );
    });

    db.prepare('INSERT INTO favorites (player_id, name, created_at) VALUES (?, ?, ?)').run(
      'RIVAL',
      'Rival Streamer',
      '2026-01-01T00:00:00.000Z',
    );

    db.prepare(
      `INSERT INTO watch_files (
        path, file_name, size, mtime_ms, match_id, upload_version, status, error, attempts, last_attempt_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      '/watch/legacy.replay',
      'legacy.replay',
      1234,
      5678,
      detail.id,
      2,
      'imported',
      null,
      0,
      '2026-01-02T00:00:00.000Z',
    );
  } finally {
    db.close();
  }
}

describe('MatchStore (DynamoDB)', () => {
  it('stores full match details in DynamoDB and reloads them after reopen', async () => {
    const options = dynamo.storeOptions();
    const detail = newDetail({ eliminations: [makeElimination({ eliminatedId: 'RIVAL' })] });

    const first = new MatchStore(options);
    await first.init();
    await first.add(detail);
    first.close();

    const second = new MatchStore(options);
    await second.init();
    expect(await second.list()).toEqual([toSummary(detail)]);
    expect(await second.get(detail.id)).toEqual(detail);
    expect((await second.list())[0].deviceBreakdown).toEqual({ console: 0, pc: 3, mobile: 0 });
    expect((await second.findByFingerprint(detail.fingerprint))?.id).toBe(detail.id);
    expect(await second.listDetails()).toHaveLength(1);
    expect((await second.opponentReport()).opponents.map((o) => o.playerId)).toEqual(['RIVAL']);

    await second.remove(detail.id);
    expect(await second.get(detail.id)).toBeUndefined();
    expect(await second.list()).toEqual([]);
    second.close();
  });

  it('isolates matches, favorites and watcher state per user partition', async () => {
    const store = await dynamo.createStore();
    const detail = newDetail({ eliminations: [makeElimination({ eliminatedId: 'RIVAL' })] });

    await store.add(detail, 'alice');
    await store.add(detail, 'bob');

    expect(await store.list('alice')).toHaveLength(1);
    expect(await store.list('bob')).toHaveLength(1);
    expect(await store.list()).toEqual([]);

    await store.addFavorite('RIVAL', 'Alice Rival', 'alice');
    expect(await store.listFavorites('alice')).toEqual([
      {
        playerId: 'RIVAL',
        name: 'Alice Rival',
        createdAt: expect.any(String),
        matches: 1,
        lastSeen: detail.playedAt,
        lastMatchId: detail.id,
      },
    ]);
    expect(await store.listFavorites('bob')).toEqual([]);
    expect((await store.get(detail.id, 'alice'))?.favoritePlayers).toEqual([
      { playerId: 'RIVAL', name: 'Alice Rival' },
    ]);
    expect((await store.get(detail.id, 'bob'))?.favoritePlayers).toBeUndefined();

    const watched = {
      path: '/watch/alice.replay',
      fileName: 'alice.replay',
      size: 10,
      mtimeMs: 20,
      matchId: detail.id,
      uploadVersion: 3,
      status: 'error' as const,
      error: 'invalid replay',
      attempts: 2,
      lastAttemptAt: '2026-01-03T00:00:00.000Z',
    };
    await store.upsertWatchedFile(watched, 'alice');
    expect(await store.getWatchedFile(watched.path, 'alice')).toEqual(watched);
    expect(await store.getWatchedFile(watched.path, 'bob')).toBeUndefined();

    expect(await store.removeFavorite('RIVAL', 'bob')).toBe(false);
    expect(await store.removeFavorite('RIVAL', 'alice')).toBe(true);
    expect(await store.listFavorites('alice')).toEqual([]);
    await store.remove(detail.id, 'alice');
    expect(await store.list('alice')).toEqual([]);
    expect(await store.list('bob')).toHaveLength(1);
    store.close();
  });

  it('replaces a match when a stale upload is reparsed', async () => {
    const store = await dynamo.createStore();
    const original = newDetail();
    await store.add(original);

    const updated = newDetail({ eliminations: [makeElimination({ eliminatedId: 'RIVAL' })] });
    updated.uploadVersion = 7;
    updated.sourceFile = 'refreshed.replay';
    updated.result = { ...updated.result, eliminations: 9 };
    await store.replace(original.id, updated);

    const detail = await store.get(original.id);
    expect(detail).toEqual(updated);
    expect(await store.list()).toHaveLength(1);
    expect((await store.list())[0].uploadVersion).toBe(7);
    store.close();
  });

  it('imports a legacy SQLite library once and marks it migrated', async () => {
    await withTempDir(async (dir) => {
      const legacy = newDetail({ eliminations: [makeElimination({ eliminatedId: 'RIVAL' })] });
      const legacyPath = path.join(dir, 'so-many-fn-bots.db');
      writeLegacySqliteDb(legacyPath, legacy);

      const options = dynamo.storeOptions({ legacySqlitePath: legacyPath });
      const first = new MatchStore(options);
      await first.init();

      const favoriteRefs = [{ playerId: 'RIVAL', name: 'Rival Streamer' }];
      expect(await first.list()).toEqual([{ ...toSummary(legacy), favoritePlayers: favoriteRefs }]);
      expect(await first.get(legacy.id)).toEqual({ ...legacy, favoritePlayers: favoriteRefs });
      expect(await first.listFavorites()).toMatchObject([
        { playerId: 'RIVAL', name: 'Rival Streamer', matches: 1, lastMatchId: legacy.id },
      ]);
      expect(await first.getWatchedFile('/watch/legacy.replay')).toMatchObject({
        path: '/watch/legacy.replay',
        status: 'imported',
        uploadVersion: 2,
        matchId: legacy.id,
      });

      // Deleting the migrated match must not re-import it on the next start.
      await first.remove(legacy.id);
      first.close();
      expect(existsSync(legacyPath)).toBe(true);

      const second = new MatchStore(options);
      await second.init();
      expect(await second.list()).toEqual([]);
      expect(await second.listFavorites()).toHaveLength(1);
      second.close();
    });
  });
});
