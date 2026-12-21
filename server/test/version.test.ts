import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { loadUploadVersion, parseUploadVersion } from '../src/version.js';

describe('upload version files', () => {
  it('parses a positive integer with surrounding whitespace', () => {
    expect(parseUploadVersion('1\n')).toBe(1);
    expect(parseUploadVersion('  42 ')).toBe(42);
  });

  it('rejects empty, zero, negative or non-numeric versions', () => {
    for (const text of ['', '0', '-1', '1.5', 'v2', '1 2']) {
      expect(() => parseUploadVersion(text)).toThrow(/positive integer/);
    }
  });

  it('loads versions.txt from disk', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'droplens-version-'));
    try {
      const file = path.join(dir, 'versions.txt');
      await writeFile(file, '12\n', 'utf8');
      expect(await loadUploadVersion(file)).toBe(12);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('reads the committed repository version file', async () => {
    const file = fileURLToPath(new URL('../../versions.txt', import.meta.url));
    const version = await loadUploadVersion(file);
    expect(Number.isSafeInteger(version)).toBe(true);
    expect(version).toBeGreaterThanOrEqual(1);
  });
});
