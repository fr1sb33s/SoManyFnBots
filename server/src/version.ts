import { readFile } from 'node:fs/promises';

export const UPLOAD_VERSION_FILE = 'versions.txt';

/** Parses the committed upload/analysis version (a positive integer). */
export function parseUploadVersion(text: string): number {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`${UPLOAD_VERSION_FILE} must contain a single positive integer (got "${trimmed}").`);
  }
  const version = Number(trimmed);
  if (!Number.isSafeInteger(version) || version < 1) {
    throw new Error(`${UPLOAD_VERSION_FILE} must contain a positive integer (got "${trimmed}").`);
  }
  return version;
}

export async function loadUploadVersion(filePath: string): Promise<number> {
  return parseUploadVersion(await readFile(filePath, 'utf8'));
}
