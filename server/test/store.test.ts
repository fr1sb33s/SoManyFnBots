import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildMatch, toSummary } from '../src/analyze.js';
import { MatchStore } from '../src/store.js';
import type { MatchDetail } from '../src/types.js';
import { makeElimination, makeRawPayload } from './helpers.js';

const meta = { sourceFile: 'match.replay', fileHash: 'abc123', now: '2026-01-16T10:00:00.000Z' };

async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'droplens-store-'));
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
      const dbPath = path.join(dir, 'droplens.db');
      const detail = newDetail({ eliminations: [makeElimination({ eliminatedId: 'RIVAL' })] });

      const first = new MatchStore(dbPath);
      await first.init();
      await first.add(detail);
      first.close();

      const second = new MatchStore(dbPath);
      await second.init();
      expect(second.list()).toEqual([toSummary(detail)]);
      expect(second.get(detail.id)).toEqual(detail);
      expect(second.findByFingerprint(detail.fingerprint)?.id).toBe(detail.id);
      expect(second.listDetails()).toHaveLength(1);
      expect(second.opponentReport().opponents.map((o) => o.playerId)).toEqual(['RIVAL']);

      await second.remove(detail.id);
      expect(second.get(detail.id)).toBeUndefined();
      expect(second.list()).toEqual([]);
      second.close();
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

      const legacyPath = path.join(dir, 'matches.json');
      const legacyRaw = JSON.stringify({ version: 1, matches: [legacy] }, null, 2);
      await writeFile(legacyPath, legacyRaw, 'utf8');

      const dbPath = path.join(dir, 'droplens.db');
      const first = new MatchStore(dbPath);
      await first.init();
      expect(first.list().map((m) => m.id)).toEqual([legacy.id]);

      const migrated = first.get(legacy.id)!;
      expect(migrated).toEqual(legacy);
      expect('eliminatedBy' in migrated).toBe(false);
      expect('eliminations' in migrated).toBe(false);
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

  it('refuses to start when a legacy matches.json is malformed', async () => {
    await withTempDir(async (dir) => {
      await writeFile(path.join(dir, 'matches.json'), '{not valid json', 'utf8');
      const store = new MatchStore(path.join(dir, 'droplens.db'));
      await expect(store.init()).rejects.toThrow(/Could not import legacy/);
    });
  });
});
