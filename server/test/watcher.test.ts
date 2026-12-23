import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ReplayDecodeError, type ReplayDecoder } from '../src/parser.js';
import type { RawReplayPayload } from '../src/types.js';
import { ReplayWatcher } from '../src/watcher.js';
import { TestDynamo } from './dynamo-helper.js';
import { makeRawPayload } from './helpers.js';

class FileDecoder implements ReplayDecoder {
  calls = 0;
  payloads = new Map<string, RawReplayPayload | Error>();
  defaultPayload: RawReplayPayload | Error = makeRawPayload();

  async decode(filePath: string): Promise<RawReplayPayload> {
    this.calls += 1;
    const payload = this.payloads.get(path.basename(filePath)) ?? this.defaultPayload;
    if (payload instanceof Error) throw payload;
    return payload;
  }
}

function payloadFor(sessionId: string, eliminations = 5): RawReplayPayload {
  const base = makeRawPayload();
  return makeRawPayload({
    replay: { ...base.replay, gameSessionId: sessionId },
    stats: base.stats ? { ...base.stats, eliminations } : null,
  });
}

async function writeReplay(filePath: string, content: string, mtimeMs: number): Promise<void> {
  await writeFile(filePath, content, 'utf8');
  const date = new Date(mtimeMs);
  await utimes(filePath, date, date);
}

const dynamo = new TestDynamo();

beforeAll(async () => {
  await dynamo.start();
});

afterAll(async () => {
  await dynamo.stop();
});

async function withWatchDir<T>(fn: (paths: { base: string; watchDir: string }) => Promise<T>): Promise<T> {
  const base = await mkdtemp(path.join(os.tmpdir(), 'smfb-watch-'));
  const watchDir = path.join(base, 'watch');
  await mkdir(watchDir, { recursive: true });
  try {
    return await fn({ base, watchDir });
  } finally {
    await rm(base, { recursive: true, force: true });
  }
}

describe('ReplayWatcher', () => {
  it('imports settled replays, waits for in-progress files, ignores others and never deletes sources', async () => {
    await withWatchDir(async ({ watchDir }) => {
      const nowMs = Date.UTC(2026, 5, 1, 12, 0, 0);
      const old = nowMs - 120_000;
      const settledFile = path.join(watchDir, 'settled.replay');
      const inProgressFile = path.join(watchDir, 'in-progress.replay');
      const notesFile = path.join(watchDir, 'notes.txt');
      await writeReplay(settledFile, 'settled replay bytes', old);
      await writeReplay(inProgressFile, 'still recording', nowMs);
      await writeReplay(notesFile, 'not a replay', old);

      const store = await dynamo.createStore();
      const decoder = new FileDecoder();
      decoder.payloads.set('settled.replay', payloadFor('session-settled'));
      decoder.payloads.set('in-progress.replay', payloadFor('session-in-progress'));

      const logs: string[] = [];
      const watcher = new ReplayWatcher({
        watchDir,
        store,
        decoder,
        uploadVersion: 1,
        settleMs: 30_000,
        now: () => nowMs,
        logger: { log: (m) => logs.push(m), warn: (m) => logs.push(m) },
      });

      await watcher.scan();
      expect(logs[logs.length - 1]).toBe(
        '[watch] Scan: 2 replay files — 1 imported, 1 waiting for writes to settle',
      );
      expect(decoder.calls).toBe(1);
      expect((await store.list()).map((m) => m.sourceFile)).toEqual(['settled.replay']);
      expect((await store.list())[0]).toMatchObject({ uploadVersion: 1 });
      expect(await store.getWatchedFile(settledFile)).toMatchObject({ status: 'imported', attempts: 0, uploadVersion: 1 });
      expect(await store.getWatchedFile(inProgressFile)).toBeUndefined();
      expect(await readFile(settledFile, 'utf8')).toBe('settled replay bytes');
      expect(await readFile(inProgressFile, 'utf8')).toBe('still recording');
      expect(await readdir(watchDir)).toEqual(['in-progress.replay', 'notes.txt', 'settled.replay']);
      expect((await store.listDetails())[0].uploadVersion).toBe(1);

      // Unchanged files are not decoded again, and every scan logs a summary.
      await watcher.scan();
      expect(decoder.calls).toBe(1);
      expect(logs[logs.length - 1]).toBe('[watch] Scan: 2 replay files — 1 unchanged, 1 waiting for writes to settle');

      // A scan with no replay files still logs a heartbeat.
      await rm(inProgressFile);
      await rm(settledFile);
      await watcher.scan();
      expect(logs[logs.length - 1]).toBe('[watch] Scan: 0 replay files — nothing to do');
      expect(await readdir(watchDir)).toEqual(['notes.txt']);
      // Re-create for the remainder of this test.
      await writeReplay(settledFile, 'settled replay bytes', old);
      await writeReplay(inProgressFile, 'still recording', nowMs);

      // Once the game stops writing, the file settles and is imported.
      await writeReplay(inProgressFile, 'still recording', old);
      await watcher.scan();
      expect(decoder.calls).toBe(2);
      expect((await store.list()).map((m) => m.sourceFile).sort()).toEqual(['in-progress.replay', 'settled.replay']);
      expect(await readFile(inProgressFile, 'utf8')).toBe('still recording');
      expect(await readdir(watchDir)).toEqual(['in-progress.replay', 'notes.txt', 'settled.replay']);
      await watcher.stop();
      store.close();
    });
  });

  it('reimports when the upload version changes and when file contents change', async () => {
    await withWatchDir(async ({ watchDir }) => {
      const nowMs = Date.UTC(2026, 5, 1, 12, 0, 0);
      const old = nowMs - 120_000;
      const file = path.join(watchDir, 'match.replay');
      await writeReplay(file, 'v1 bytes', old);

      const store = await dynamo.createStore();
      const decoder = new FileDecoder();
      decoder.payloads.set('match.replay', payloadFor('session-versioned', 4));

      const logs: string[] = [];
      const first = new ReplayWatcher({
        watchDir,
        store,
        decoder,
        uploadVersion: 1,
        settleMs: 30_000,
        now: () => nowMs,
        logger: { log: (m) => logs.push(m), warn: (m) => logs.push(m) },
      });
      await first.scan();
      expect(await store.list()).toHaveLength(1);
      expect((await store.list())[0].uploadVersion).toBe(1);
      expect(await readFile(file, 'utf8')).toBe('v1 bytes');

      // Bump the upload version: the unchanged file is reparsed and updated.
      const second = new ReplayWatcher({
        watchDir,
        store,
        decoder,
        uploadVersion: 2,
        settleMs: 30_000,
        now: () => nowMs,
        logger: { log: (m) => logs.push(m), warn: (m) => logs.push(m) },
      });
      await second.scan();
      expect(decoder.calls).toBe(2);
      expect(await store.list()).toHaveLength(1);
      const reparsed = await store.list();
      expect((await store.get(reparsed[0].id))?.uploadVersion).toBe(2);
      expect(await store.getWatchedFile(file)).toMatchObject({ status: 'imported', uploadVersion: 2 });
      expect(logs.some((line) => line.includes('Reparsed match.replay'))).toBe(true);
      expect(await readFile(file, 'utf8')).toBe('v1 bytes');

      // A changed file (new size/mtime) is decoded again, even at the same version.
      await writeReplay(file, 'v2 bytes changed', old + 60_000);
      decoder.payloads.set('match.replay', payloadFor('session-changed', 7));
      await second.scan();
      expect(decoder.calls).toBe(3);
      expect(await store.list()).toHaveLength(2);
      expect(await store.getWatchedFile(file)).toMatchObject({ status: 'imported', uploadVersion: 2 });
      expect(await readFile(file, 'utf8')).toBe('v2 bytes changed');
      await second.stop();
      store.close();
    });
  });

  it('records decode failures, backs off retries, and picks the file up once it becomes decodable', async () => {
    await withWatchDir(async ({ watchDir }) => {
      let nowMs = Date.UTC(2026, 5, 1, 12, 0, 0);
      const file = path.join(watchDir, 'partial.replay');
      await writeReplay(file, 'partial bytes', nowMs - 120_000);

      const store = await dynamo.createStore();
      const decoder = new FileDecoder();
      decoder.payloads.set('partial.replay', new ReplayDecodeError('This replay could not be decoded: Invalid replay file'));
      const warnings: string[] = [];
      const watcher = new ReplayWatcher({
        watchDir,
        store,
        decoder,
        uploadVersion: 1,
        intervalMs: 10_000,
        settleMs: 30_000,
        retryBaseMs: 1_000,
        retryMaxMs: 8_000,
        now: () => nowMs,
        logger: { log: () => undefined, warn: (m) => warnings.push(m) },
      });

      await watcher.scan();
      expect(decoder.calls).toBe(1);
      expect(await store.list()).toEqual([]);
      expect(await store.getWatchedFile(file)).toMatchObject({
        status: 'error',
        attempts: 1,
        error: 'This replay could not be decoded: Invalid replay file',
      });
      expect(await readFile(file, 'utf8')).toBe('partial bytes');

      // Within the retry delay: no new decode attempt.
      nowMs += 500;
      await watcher.scan();
      expect(decoder.calls).toBe(1);

      // After the base delay: retry, fail again, schedule a longer backoff.
      nowMs += 600;
      await watcher.scan();
      expect(decoder.calls).toBe(2);
      expect(await store.getWatchedFile(file)).toMatchObject({ status: 'error', attempts: 2 });
      expect(warnings).toHaveLength(2);
      expect(warnings[1]).toContain('attempt 2');

      nowMs += 1_000;
      await watcher.scan();
      expect(decoder.calls).toBe(2);

      // The game finishes writing; the file changes and decodes successfully.
      await writeReplay(file, 'complete valid replay', nowMs - 60_000);
      decoder.payloads.set('partial.replay', payloadFor('session-recovered'));
      await watcher.scan();
      expect(decoder.calls).toBe(3);
      expect((await store.list()).map((m) => m.sourceFile)).toEqual(['partial.replay']);
      expect(await store.getWatchedFile(file)).toMatchObject({ status: 'imported', attempts: 0, error: null });
      expect(await readFile(file, 'utf8')).toBe('complete valid replay');
      await watcher.stop();
      store.close();
    });
  });
});
