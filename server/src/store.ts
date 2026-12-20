import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { sortSummaries, toSummary } from './analyze.js';
import type { MatchDetail, MatchSummary } from './types.js';

interface StoreFile {
  version: 1;
  matches: MatchDetail[];
}

/**
 * A tiny JSON-file store. Everything is local, human-inspectable and easy to
 * back up: all matches live in data/matches.json.
 */
export class MatchStore {
  private readonly matches = new Map<string, MatchDetail>();
  private writeChain: Promise<void> = Promise.resolve();

  constructor(private readonly filePath: string) {}

  async init(): Promise<void> {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    try {
      const raw = await readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<StoreFile>;
      if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.matches)) {
        throw new Error('Unrecognised matches.json format');
      }
      this.matches.clear();
      for (const match of parsed.matches) {
        if (match && typeof match.id === 'string') this.matches.set(match.id, match);
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') return; // fresh install
      throw new Error(
        `Could not read ${this.filePath}: ${error instanceof Error ? error.message : String(error)}. ` +
          'Move the file aside to start with an empty library.',
      );
    }
  }

  list(): MatchSummary[] {
    return sortSummaries([...this.matches.values()].map(toSummary));
  }

  get(id: string): MatchDetail | undefined {
    return this.matches.get(id);
  }

  /** All stored match details (including players), for library-wide aggregation. */
  listDetails(): MatchDetail[] {
    return [...this.matches.values()];
  }

  findByFingerprint(fingerprint: string): MatchDetail | undefined {
    for (const match of this.matches.values()) {
      if (match.fingerprint === fingerprint) return match;
    }
    return undefined;
  }

  async add(detail: MatchDetail): Promise<void> {
    this.matches.set(detail.id, detail);
    await this.persist();
  }

  async remove(id: string): Promise<boolean> {
    const existed = this.matches.delete(id);
    if (existed) await this.persist();
    return existed;
  }

  private persist(): Promise<void> {
    const snapshot: StoreFile = {
      version: 1,
      matches: [...this.matches.values()],
    };
    const json = `${JSON.stringify(snapshot, null, 2)}\n`;
    const tempPath = `${this.filePath}.tmp`;

    // Serialise writes so concurrent imports cannot interleave.
    const run = this.writeChain
      .catch(() => undefined)
      .then(async () => {
        await mkdir(path.dirname(this.filePath), { recursive: true });
        await writeFile(tempPath, json, 'utf8');
        await rename(tempPath, this.filePath);
      });
    this.writeChain = run;
    return run;
  }
}
