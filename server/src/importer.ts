import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { buildMatch, toSummary } from './analyze.js';
import type { ReplayDecoder } from './parser.js';
import type { MatchStore } from './store.js';
import type { ImportResult } from './types.js';

export interface ImportReplayParams {
  store: MatchStore;
  decoder: ReplayDecoder;
  uploadVersion: number;
  filePath: string;
  originalName: string | undefined;
  now?: () => string;
  /** Optional user namespace for multi-user cloud imports (defaults to store default). */
  userId?: string;
}

export function sanitizeFileName(original: string | undefined): string {
  const base = path.basename(original ?? 'replay.replay');
  // Strip control characters and limit length; keep it purely for display.
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return (cleaned || 'replay.replay').slice(0, 180);
}

function hashFile(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

/**
 * Decodes a replay file and adds/replaces/dedupes the match record.
 * The caller owns file cleanup: the HTTP route deletes its temporary upload,
 * while the watcher reads mounted source files without ever deleting them.
 */
export async function importReplayFile({
  store,
  decoder,
  uploadVersion,
  filePath,
  originalName,
  now = () => new Date().toISOString(),
  userId,
}: ImportReplayParams): Promise<ImportResult> {
  const payload = await decoder.decode(filePath);
  const fileHash = await hashFile(filePath);
  const detail = buildMatch(payload, {
    sourceFile: sanitizeFileName(originalName),
    fileHash,
    now: now(),
    uploadVersion,
  });

  const existing = await store.findByFingerprint(detail.fingerprint, userId);
  if (existing) {
    if (existing.uploadVersion !== uploadVersion) {
      await store.replace(existing.id, detail, userId);
      const replaced = await store.get(existing.id, userId);
      return { match: toSummary(replaced ?? detail), duplicate: false, reparsed: true };
    }
    return { match: toSummary(existing), duplicate: true };
  }

  await store.add(detail, userId);
  return { match: toSummary((await store.get(detail.id, userId)) ?? detail), duplicate: false };
}
