import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { DEFAULT_DECODE_TIMEOUT_MS, DotnetReplayDecoder, resolveDotnetPath } from './parser.js';
import { MatchStore } from './store.js';
import { loadUploadVersion, UPLOAD_VERSION_FILE } from './version.js';
import { ReplayWatcher } from './watcher.js';

const here = path.dirname(fileURLToPath(import.meta.url));
// server/src (dev via tsx) and server/dist (build) are both two levels below the repo root.
const rootDir = path.resolve(here, '../..');

function readEnv(name: string): string | undefined {
  const primary = process.env[`SMFB_${name}`];
  if (primary !== undefined && primary.trim() !== '') return primary;
  return process.env[`DROPLENS_${name}`];
}

const dataDirRaw = readEnv('DATA_DIR');
const dataDir = dataDirRaw ? path.resolve(dataDirRaw) : path.join(rootDir, 'data');

const dotnetPath = resolveDotnetPath();

function readPositiveMs(raw: string | undefined, fallback: number, name: string): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    console.warn(`[smfb] Ignoring invalid ${name}="${raw}"; using ${fallback} ms.`);
    return fallback;
  }
  return Math.floor(parsed);
}

const decodeTimeoutMs = readPositiveMs(
  readEnv('DECODE_TIMEOUT_MS'),
  DEFAULT_DECODE_TIMEOUT_MS,
  'SMFB_DECODE_TIMEOUT_MS',
);
const watchDirRaw = readEnv('WATCH_DIR')?.trim();
const watchDir = watchDirRaw ? path.resolve(watchDirRaw) : null;
const watchIntervalMs = readPositiveMs(readEnv('WATCH_INTERVAL_MS'), 60_000, 'SMFB_WATCH_INTERVAL_MS');
const watchSettleMs = readPositiveMs(readEnv('WATCH_SETTLE_MS'), 30_000, 'SMFB_WATCH_SETTLE_MS');

const parserDllRaw = readEnv('PARSER_DLL');
const parserDll = parserDllRaw
  ? path.resolve(parserDllRaw)
  : path.join(rootDir, 'parser', 'bin', 'Release', 'net10.0', 'ReplayDecoder.dll');

const webDist = path.join(rootDir, 'web', 'dist');

const versionsPath = path.join(rootDir, UPLOAD_VERSION_FILE);
let uploadVersion: number;
try {
  uploadVersion = await loadUploadVersion(versionsPath);
} catch (error) {
  console.error(
    `[smfb] Could not read the upload version from ${versionsPath}: ${
      error instanceof Error ? error.message : String(error)
    }`,
  );
  process.exit(1);
}

const dynamoTable = readEnv('DYNAMODB_TABLE')?.trim() || 'so-many-fn-bots';
const dynamoEndpoint = readEnv('DYNAMODB_ENDPOINT')?.trim() || undefined;
const dynamoRegion = readEnv('DYNAMODB_REGION')?.trim() || process.env.AWS_REGION || 'us-east-1';
const userId = readEnv('USER_ID')?.trim() || 'local';
const legacySqliteCandidates = [
  path.join(dataDir, 'so-many-fn-bots.db'),
  path.join(dataDir, 'droplens.db'),
];
const legacySqlitePath = legacySqliteCandidates.find((candidate) => existsSync(candidate)) ?? null;

const store = new MatchStore({
  tableName: dynamoTable,
  endpoint: dynamoEndpoint,
  region: dynamoRegion,
  userId,
  legacySqlitePath,
});
await store.init();

const decoder = new DotnetReplayDecoder(dotnetPath, parserDll, decodeTimeoutMs);
const app = createApp({ store, decoder, dataDir, webDist, uploadVersion });

const watcher = watchDir
  ? new ReplayWatcher({
      watchDir,
      store,
      decoder,
      uploadVersion,
      intervalMs: watchIntervalMs,
      settleMs: watchSettleMs,
    })
  : null;

const port = Number(process.env.PORT ?? 8787);
const host = process.env.HOST ?? '127.0.0.1';

if (!existsSync(parserDll)) {
  console.warn('[smfb] Replay decoder DLL not found at', parserDll);
  console.warn('[smfb] Run "npm run build:parser" before importing replays.');
}

// Warn at startup rather than letting every upload fail with a decode error.
const runtimeCheck = spawnSync(dotnetPath, ['--list-runtimes'], {
  encoding: 'utf8',
  windowsHide: true,
  env: { ...process.env, DOTNET_NOLOGO: '1', DOTNET_CLI_TELEMETRY_OPTOUT: '1' },
});
const hasDotnet10Runtime =
  !runtimeCheck.error &&
  runtimeCheck.status === 0 &&
  /Microsoft\.NETCore\.App\s+10\./.test(runtimeCheck.stdout ?? '');

if (!hasDotnet10Runtime) {
  console.warn(`[smfb] .NET 10 runtime was not found via "${dotnetPath}".`);
  console.warn(
    '[smfb] Install the .NET 10 SDK (or runtime), or set SMFB_DOTNET to its full path, then restart.',
  );
}

const server = app.listen(port, host, () => {
  console.log(`\n  So Many Fn Bots is running at http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`);
  console.log(`  Data folder: ${dataDir}`);
  console.log(
    `  DynamoDB table: ${dynamoTable}${dynamoEndpoint ? ` at ${dynamoEndpoint}` : ''} (user "${userId}")`,
  );
  if (legacySqlitePath) {
    console.log(`  Legacy SQLite library (auto-migrated once): ${legacySqlitePath}`);
  }
  console.log(`  Upload version: ${uploadVersion} (${versionsPath})`);
  if (watcher) {
    console.log(
      `  Watching replays: ${watcher.directory} every ${watchIntervalMs} ms (settle ${watchSettleMs} ms)`,
    );
  }
  console.log(`  Decoder runtime: ${dotnetPath}\n`);
  watcher?.start();
});

server.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`Port ${port} is already in use. Set PORT to a different value and try again.`);
    process.exit(1);
  }
  throw error;
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    server.close(() => {
      void (watcher?.stop() ?? Promise.resolve()).finally(() => {
        store.close();
        process.exit(0);
      });
    });
  });
}
