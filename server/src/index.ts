import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { DotnetReplayDecoder } from './parser.js';
import { MatchStore } from './store.js';

const here = path.dirname(fileURLToPath(import.meta.url));
// server/src (dev via tsx) and server/dist (build) are both two levels below the repo root.
const rootDir = path.resolve(here, '../..');

const dataDir = process.env.DROPLENS_DATA_DIR
  ? path.resolve(process.env.DROPLENS_DATA_DIR)
  : path.join(rootDir, 'data');

function resolveDotnet(): string {
  if (process.env.DROPLENS_DOTNET) return process.env.DROPLENS_DOTNET;
  if (process.env.DOTNET_ROOT) {
    const candidate = path.join(
      process.env.DOTNET_ROOT,
      process.platform === 'win32' ? 'dotnet.exe' : 'dotnet',
    );
    if (existsSync(candidate)) return candidate;
  }
  return process.platform === 'win32' ? 'dotnet.exe' : 'dotnet';
}

const parserDll = process.env.DROPLENS_PARSER_DLL
  ? path.resolve(process.env.DROPLENS_PARSER_DLL)
  : path.join(rootDir, 'parser', 'bin', 'Release', 'net10.0', 'ReplayDecoder.dll');

const webDist = path.join(rootDir, 'web', 'dist');

const store = new MatchStore(path.join(dataDir, 'matches.json'));
await store.init();

const decoder = new DotnetReplayDecoder(resolveDotnet(), parserDll);
const app = createApp({ store, decoder, dataDir, webDist });

const port = Number(process.env.PORT ?? 8787);
const host = process.env.HOST ?? '127.0.0.1';

if (!existsSync(parserDll)) {
  console.warn('[droplens] Replay decoder DLL not found at', parserDll);
  console.warn('[droplens] Run "npm run build:parser" before importing replays.');
}

const server = app.listen(port, host, () => {
  console.log(`\n  DropLens is running at http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`);
  console.log(`  Data folder: ${dataDir}\n`);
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
    server.close(() => process.exit(0));
  });
}
