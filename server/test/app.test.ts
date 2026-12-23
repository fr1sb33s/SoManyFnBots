import { mkdtemp, readdir, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { ReplayDecodeError, type ReplayDecoder } from '../src/parser.js';
import { MatchStore } from '../src/store.js';
import type { RawReplayPayload } from '../src/types.js';
import { TestDynamo, updateMatchItem } from './dynamo-helper.js';
import { makeElimination, makePlayer, makeRawPayload } from './helpers.js';

interface TestServer {
  baseUrl: string;
  dataDir: string;
  tableName: string;
  endpoint: string;
  userId: string;
  store: MatchStore;
  close: () => Promise<void>;
}

const dynamo = new TestDynamo();

beforeAll(async () => {
  await dynamo.start();
});

afterAll(async () => {
  await dynamo.stop();
});

class FakeDecoder implements ReplayDecoder {
  calls = 0;
  payload: RawReplayPayload | Error = makeRawPayload();

  async decode(): Promise<RawReplayPayload> {
    this.calls += 1;
    if (this.payload instanceof Error) throw this.payload;
    return this.payload;
  }
}

const TEST_UPLOAD_VERSION = 7;

async function startServer(decoder: FakeDecoder, uploadVersion = TEST_UPLOAD_VERSION): Promise<TestServer> {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'smfb-test-'));
  const options = dynamo.storeOptions();
  const store = new MatchStore(options);
  await store.init();
  const app = createApp({ store, decoder, dataDir, uploadVersion });
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    dataDir,
    tableName: options.tableName,
    endpoint: options.endpoint!,
    userId: options.userId!,
    store,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      store.close();
      await rm(dataDir, { recursive: true, force: true });
    },
  };
}

function replayForm(filename = 'match.replay', bytes = Buffer.from('not a real replay')): FormData {
  const form = new FormData();
  form.append('replay', new Blob([bytes], { type: 'application/octet-stream' }), filename);
  return form;
}

describe('So Many Fn Bots API', () => {
  let decoder: FakeDecoder;
  let server: TestServer;

  beforeEach(async () => {
    decoder = new FakeDecoder();
    server = await startServer(decoder);
  });

  afterEach(async () => {
    await server.close();
  });

  it('starts empty and reports health', async () => {
    const health = await fetch(`${server.baseUrl}/api/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ ok: true, name: 'so-many-fn-bots' });

    const list = await fetch(`${server.baseUrl}/api/matches`);
    expect(await list.json()).toEqual({ matches: [] });
  });

  it('imports a replay and returns the lobby breakdown', async () => {
    const response = await fetch(`${server.baseUrl}/api/matches/import`, {
      method: 'POST',
      body: replayForm(),
    });
    expect(response.status).toBe(201);
    const result = (await response.json()) as { match: any; duplicate: boolean };
    expect(result.duplicate).toBe(false);
    expect(result.match.uploadVersion).toBe(TEST_UPLOAD_VERSION);
    expect(result.match).toMatchObject({
      sourceFile: 'match.replay',
      playlist: { label: 'Zero Build · Squads' },
      lobby: {
        tracked: 5,
        realPlayers: 3,
        bots: 2,
        npcs: 0,
        overflow: 0,
        botShare: 0.4,
      },
      result: { placement: 1, eliminations: 5, victory: true },
      deviceBreakdown: { console: 0, pc: 3, mobile: 0 },
    });
    expect(result.match.players).toBeUndefined();

    const list = await (await fetch(`${server.baseUrl}/api/matches`)).json();
    expect(list.matches).toHaveLength(1);
    expect(list.matches[0].id).toBe(result.match.id);

    const detailRes = await fetch(`${server.baseUrl}/api/matches/${result.match.id}`);
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as { match: any };
    expect(detail.match.uploadVersion).toBe(TEST_UPLOAD_VERSION);
    expect(detail.match.players).toHaveLength(5);
    expect(detail.match.players.filter((p: any) => p.isBot)).toHaveLength(2);
    expect(detail.match.teams).toHaveLength(2);
  });

  it('treats re-importing the same match at the same upload version as a duplicate', async () => {
    const first = await fetch(`${server.baseUrl}/api/matches/import`, { method: 'POST', body: replayForm() });
    expect(first.status).toBe(201);
    const firstBody = (await first.json()) as { match: { id: string; uploadVersion: number } };
    expect(firstBody.match.uploadVersion).toBe(TEST_UPLOAD_VERSION);

    // Different decoded output with the same fingerprint must NOT replace a current-version record.
    decoder.payload = makeRawPayload({ stats: { ...makeRawPayload().stats!, eliminations: 99 } });
    const second = await fetch(`${server.baseUrl}/api/matches/import`, {
      method: 'POST',
      body: replayForm('renamed.replay', Buffer.from('different bytes, same session')),
    });
    expect(second.status).toBe(200);
    const secondBody = (await second.json()) as { match: { id: string }; duplicate: boolean; reparsed?: boolean };
    expect(secondBody.duplicate).toBe(true);
    expect(secondBody.reparsed).toBeUndefined();
    expect(secondBody.match.id).toBe(firstBody.match.id);

    const detail = (await (await fetch(`${server.baseUrl}/api/matches/${firstBody.match.id}`)).json()) as { match: any };
    expect(detail.match.result.eliminations).toBe(5);
    expect(detail.match.uploadVersion).toBe(TEST_UPLOAD_VERSION);

    const list = await (await fetch(`${server.baseUrl}/api/matches`)).json();
    expect(list.matches).toHaveLength(1);
    expect(decoder.calls).toBe(2);
  });

  it('reparses and replaces a re-uploaded match whose stored upload version is stale', async () => {
    const first = await fetch(`${server.baseUrl}/api/matches/import`, { method: 'POST', body: replayForm() });
    expect(first.status).toBe(201);
    const firstBody = (await first.json()) as { match: { id: string; uploadVersion: number } };

    // Simulate a record decoded by an older upload version (e.g. before a field was added).
    await updateMatchItem(
      { tableName: server.tableName, endpoint: server.endpoint, userId: server.userId },
      firstBody.match.id,
      'SET uploadVersion = :version',
      { ':version': 2 },
    );

    decoder.payload = makeRawPayload({ stats: { ...makeRawPayload().stats!, eliminations: 9 } });
    const second = await fetch(`${server.baseUrl}/api/matches/import`, {
      method: 'POST',
      body: replayForm('refreshed.replay', Buffer.from('different bytes, same session')),
    });
    expect(second.status).toBe(200);
    const secondBody = (await second.json()) as {
      match: { id: string; uploadVersion: number };
      duplicate: boolean;
      reparsed?: boolean;
    };
    expect(secondBody.duplicate).toBe(false);
    expect(secondBody.reparsed).toBe(true);
    expect(secondBody.match.id).toBe(firstBody.match.id);
    expect(secondBody.match.uploadVersion).toBe(TEST_UPLOAD_VERSION);

    const detail = (await (await fetch(`${server.baseUrl}/api/matches/${firstBody.match.id}`)).json()) as { match: any };
    expect(detail.match.result.eliminations).toBe(9);
    expect(detail.match.uploadVersion).toBe(TEST_UPLOAD_VERSION);
    expect(detail.match.sourceFile).toBe('refreshed.replay');

    const list = (await (await fetch(`${server.baseUrl}/api/matches`)).json()) as {
      matches: Array<{ id: string; uploadVersion: number }>;
    };
    expect(list.matches).toHaveLength(1);
    expect(list.matches[0].uploadVersion).toBe(TEST_UPLOAD_VERSION);
    expect(decoder.calls).toBe(2);
  });

  it('rejects non-replay files before decoding', async () => {
    const response = await fetch(`${server.baseUrl}/api/matches/import`, {
      method: 'POST',
      body: replayForm('notes.txt', Buffer.from('hello')),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: 'INVALID_FILE_TYPE' } });
    expect(decoder.calls).toBe(0);
  });

  it('requires a file in the replay field', async () => {
    const response = await fetch(`${server.baseUrl}/api/matches/import`, { method: 'POST', body: new FormData() });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: 'NO_FILE' } });
  });

  it('rejects empty files', async () => {
    const response = await fetch(`${server.baseUrl}/api/matches/import`, {
      method: 'POST',
      body: replayForm('empty.replay', Buffer.alloc(0)),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: 'EMPTY_FILE' } });
    expect(decoder.calls).toBe(0);
  });

  it('surfaces decoder failures as readable errors and cleans up temp files', async () => {
    decoder.payload = new ReplayDecodeError('This replay could not be decoded: unsupported replay version.');
    const response = await fetch(`${server.baseUrl}/api/matches/import`, { method: 'POST', body: replayForm() });
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({
      error: { code: 'DECODE_FAILED', message: 'This replay could not be decoded: unsupported replay version.' },
    });

    const uploads = await readdir(path.join(server.dataDir, 'uploads'));
    expect(uploads).toEqual([]);

    const list = await (await fetch(`${server.baseUrl}/api/matches`)).json();
    expect(list.matches).toEqual([]);
  });

  it('deletes a match and returns 404 afterwards', async () => {
    const created = (await (
      await fetch(`${server.baseUrl}/api/matches/import`, { method: 'POST', body: replayForm() })
    ).json()) as { match: { id: string } };

    const deleted = await fetch(`${server.baseUrl}/api/matches/${created.match.id}`, { method: 'DELETE' });
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toEqual({ ok: true });

    const missing = await fetch(`${server.baseUrl}/api/matches/${created.match.id}`);
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ error: { code: 'MATCH_NOT_FOUND' } });

    const deleteAgain = await fetch(`${server.baseUrl}/api/matches/${created.match.id}`, { method: 'DELETE' });
    expect(deleteAgain.status).toBe(404);
  });

  it('returns JSON for unknown API routes', async () => {
    const response = await fetch(`${server.baseUrl}/api/nope`);
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: { code: 'NOT_FOUND' } });
  });

  it('reloads persisted matches from DynamoDB', async () => {
    const first = await fetch(`${server.baseUrl}/api/matches/import`, { method: 'POST', body: replayForm() });
    const created = (await first.json()) as { match: { id: string } };

    const store = new MatchStore({
      tableName: server.tableName,
      endpoint: server.endpoint,
      userId: server.userId,
    });
    await store.init();
    expect((await store.list()).map((m) => m.id)).toEqual([created.match.id]);
    expect((await store.get(created.match.id))?.players).toHaveLength(5);
    store.close();
  });

  it('serves frequent real-player opponents aggregated by player ID', async () => {
    const first = await fetch(`${server.baseUrl}/api/matches/import`, { method: 'POST', body: replayForm('first.replay') });
    expect(first.status).toBe(201);

    const base = makeRawPayload();
    decoder.payload = makeRawPayload({
      replay: { ...base.replay, gameSessionId: 'session-2', timestamp: '2026-02-01T10:00:00.000' },
      players: [
        makePlayer({ index: 10, playerId: 'OWNER', epicId: 'OWNER', name: 'Recorder', isReplayOwner: true, teamIndex: 3, placement: 1, kills: 5, teamKills: 7 }),
        makePlayer({ index: 11, playerId: 'MATE', epicId: 'MATE', name: 'Teammate', teamIndex: 3, placement: 1, kills: 2 }),
        makePlayer({ index: 20, playerId: 'RIVAL', epicId: 'RIVAL', name: 'Rival Renamed', teamIndex: 7, placement: 2, kills: 1 }),
        makePlayer({ index: 30, playerId: 'bot-1', epicId: null, name: 'Bot Alpha', isBot: true, botId: 'bot-1', teamIndex: 4, placement: null, kills: 1 }),
      ],
    });
    const second = await fetch(`${server.baseUrl}/api/matches/import`, { method: 'POST', body: replayForm('second.replay') });
    const secondBody = (await second.json()) as { match: { id: string } };
    expect(second.status).toBe(201);

    const reportRes = await fetch(`${server.baseUrl}/api/opponents`);
    expect(reportRes.status).toBe(200);
    const report = (await reportRes.json()) as {
      opponents: Array<{ playerId: string; name: string; matches: number; lastMatchId: string }>;
      analyzedMatches: number;
      legacyMatches: number;
    };
    expect(report.analyzedMatches).toBe(2);
    expect(report.legacyMatches).toBe(0);
    expect(report.opponents).toHaveLength(1);
    expect(report.opponents[0]).toMatchObject({
      playerId: 'RIVAL',
      name: 'Rival Renamed',
      matches: 2,
      lastMatchId: secondBody.match.id,
    });
    expect(report.opponents[0]).not.toHaveProperty('lastTime');
    expect(report.opponents.some((o) => o.playerId === 'MATE' || o.playerId === 'OWNER' || o.playerId === 'bot-1')).toBe(false);
  });

  it('returns owner eliminations on the match detail and eliminatedBy on summaries', async () => {
    decoder.payload = makeRawPayload({
      eliminations: [
        makeElimination({ time: '01:41', eliminatedId: 'RIVAL' }),
        makeElimination({ time: '02:53', knocked: true, eliminatedId: 'bot-1' }),
        makeElimination({ time: '05:00', eliminatorId: 'RIVAL', eliminatedId: 'OWNER' }),
      ],
    });
    const response = await fetch(`${server.baseUrl}/api/matches/import`, { method: 'POST', body: replayForm() });
    const result = (await response.json()) as { match: any };
    expect(result.match.eliminations).toBeUndefined();
    expect(result.match.eliminatedBy).toEqual({ name: 'Rival', kind: 'real', platform: 'WIN', time: '05:00' });

    const detail = (await (await fetch(`${server.baseUrl}/api/matches/${result.match.id}`)).json()) as { match: any };
    expect(detail.match.eliminations).toEqual([
      { time: '01:41', elapsedMs: 90_000, victimName: 'Rival', victimKind: 'real' },
    ]);
    expect(detail.match.eliminatedBy).toEqual({ name: 'Rival', kind: 'real', platform: 'WIN', time: '05:00' });
  });

  it('manages favorite player IDs and flags them on match summaries and details', async () => {
    // Add a favorite before any match exists; it starts unseen.
    const createdRes = await fetch(`${server.baseUrl}/api/favorites`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ playerId: 'RIVAL', name: 'Rival Streamer' }),
    });
    expect(createdRes.status).toBe(201);
    const created = (await createdRes.json()) as { favorite: any; created: boolean };
    expect(created.created).toBe(true);
    expect(created.favorite).toMatchObject({
      playerId: 'RIVAL',
      name: 'Rival Streamer',
      matches: 0,
      lastSeen: null,
      lastMatchId: null,
    });

    // Importing a match containing that player ID flags it in the import summary,
    // list and detail responses.
    const importedRes = await fetch(`${server.baseUrl}/api/matches/import`, {
      method: 'POST',
      body: replayForm(),
    });
    const imported = (await importedRes.json()) as { match: any };
    expect(imported.match.favoritePlayers).toEqual([{ playerId: 'RIVAL', name: 'Rival Streamer' }]);

    const listRes = await (await fetch(`${server.baseUrl}/api/matches`)).json();
    expect(listRes.matches[0].favoritePlayers).toEqual([{ playerId: 'RIVAL', name: 'Rival Streamer' }]);
    const detail = (await (await fetch(`${server.baseUrl}/api/matches/${imported.match.id}`)).json()) as {
      match: any;
    };
    expect(detail.match.favoritePlayers).toEqual([{ playerId: 'RIVAL', name: 'Rival Streamer' }]);

    const favoritesRes = await (await fetch(`${server.baseUrl}/api/favorites`)).json();
    expect(favoritesRes.favorites).toHaveLength(1);
    expect(favoritesRes.favorites[0]).toMatchObject({
      playerId: 'RIVAL',
      name: 'Rival Streamer',
      matches: 1,
      lastMatchId: imported.match.id,
    });

    // Updating an existing favorite keeps createdAt and updates the displayed name.
    const updatedRes = await fetch(`${server.baseUrl}/api/favorites`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ playerId: 'RIVAL', name: 'Renamed Streamer' }),
    });
    expect(updatedRes.status).toBe(200);
    const updated = (await updatedRes.json()) as { favorite: any; created: boolean };
    expect(updated.created).toBe(false);
    expect(updated.favorite.name).toBe('Renamed Streamer');
    expect(updated.favorite.createdAt).toBe(created.favorite.createdAt);
    const updatedList = await (await fetch(`${server.baseUrl}/api/matches`)).json();
    expect(updatedList.matches[0].favoritePlayers).toEqual([{ playerId: 'RIVAL', name: 'Renamed Streamer' }]);

    // Invalid favorites are rejected.
    const badRes = await fetch(`${server.baseUrl}/api/favorites`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ playerId: '   ', name: '' }),
    });
    expect(badRes.status).toBe(400);
    expect(await badRes.json()).toMatchObject({ error: { code: 'BAD_FAVORITE' } });

    // Removing a favorite clears the flags and returns 404 on a second delete.
    const deleted = await fetch(`${server.baseUrl}/api/favorites/RIVAL`, { method: 'DELETE' });
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toEqual({ ok: true });
    const clearedList = await (await fetch(`${server.baseUrl}/api/matches`)).json();
    expect(clearedList.matches[0].favoritePlayers).toBeUndefined();
    const detailAfter = (await (await fetch(`${server.baseUrl}/api/matches/${imported.match.id}`)).json()) as {
      match: any;
    };
    expect(detailAfter.match.favoritePlayers).toBeUndefined();
    const missing = await fetch(`${server.baseUrl}/api/favorites/RIVAL`, { method: 'DELETE' });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ error: { code: 'FAVORITE_NOT_FOUND' } });
  });
});
