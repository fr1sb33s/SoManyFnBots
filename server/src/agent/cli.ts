import { stat } from 'node:fs/promises';
import path from 'node:path';
import { AgentApi } from './api.js';
import {
  AgentAuthError,
  CredentialsManager,
  fetchCloudConfig,
  loginWithBrowser,
  normalizeApiUrl,
} from './auth.js';
import { AgentStore } from './home.js';
import { RemoteReplayWatcher } from './watcher.js';

const DEFAULT_INTERVAL_SECONDS = 60;
const DEFAULT_SETTLE_SECONDS = 30;

type AgentCommand = 'login' | 'logout' | 'status' | 'watch';

export interface ParsedAgentArgs {
  command: AgentCommand | 'help';
  apiUrl?: string;
  dir?: string;
  intervalMs?: number;
  settleMs?: number;
  once: boolean;
  noBrowser: boolean;
}

export function agentUsage(): string {
  return `So Many Fn Bots desktop upload agent

Usage:
  smfb-agent <command> [options]

Commands:
  login   Sign in with Google and store credentials locally
  logout  Remove saved credentials from this machine
  status  Show the configured API, signed-in account, and watcher state
  watch   Watch your Fortnite Demos folder and auto-upload new replays

Options:
  --api-url <url>        Cloud app URL (CloudFront AppUrl from stack outputs)
  --dir <path>           Fortnite Demos folder for "watch" (or SMFB_WATCH_DIR)
  --interval <seconds>   Poll interval for "watch" (default ${DEFAULT_INTERVAL_SECONDS})
  --settle <seconds>     Wait after last file change before uploading (default ${DEFAULT_SETTLE_SECONDS})
  --once                 Scan once and exit (for cron / Windows Task Scheduler)
  --no-browser           On "login", print the sign-in URL instead of opening a browser
  -h, --help             Show this help

Examples:
  smfb-agent login --api-url "https://<your-cloudfront-domain>"
  smfb-agent watch --dir "C:\\Users\\You\\AppData\\Local\\FortniteGame\\Saved\\Demos"
  smfb-agent watch --dir "/mnt/c/Users/You/AppData/Local/FortniteGame/Saved/Demos" --once

State and tokens are stored under ~/.smfb (override with SMFB_AGENT_HOME).`;
}

function parseSeconds(value: string, flagName: string): number {
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds <= 0) {
    throw new Error(`${flagName} must be a positive number of seconds.`);
  }
  return Math.round(seconds * 1000);
}

export function parseAgentArgs(argv: string[]): ParsedAgentArgs {
  if (argv.length === 0) return { command: 'help', once: false, noBrowser: false };
  if (argv[0] === '-h' || argv[0] === '--help' || argv[0] === 'help') {
    return { command: 'help', once: false, noBrowser: false };
  }
  const command = argv[0];
  if (command !== 'login' && command !== 'logout' && command !== 'status' && command !== 'watch') {
    throw new Error(`Unknown command: ${command}`);
  }

  const parsed: ParsedAgentArgs = { command, once: false, noBrowser: false };
  const valueFlags = new Map<string, (value: string) => void>([
    ['--api-url', (value) => { parsed.apiUrl = value; }],
    ['--dir', (value) => { parsed.dir = value; }],
    ['--interval', (value) => { parsed.intervalMs = parseSeconds(value, '--interval'); }],
    ['--settle', (value) => { parsed.settleMs = parseSeconds(value, '--settle'); }],
  ]);

  for (let index = 1; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '-h' || arg === '--help') {
      return { command: 'help', once: false, noBrowser: false };
    }
    if (arg === '--once') {
      parsed.once = true;
      continue;
    }
    if (arg === '--no-browser') {
      parsed.noBrowser = true;
      continue;
    }
    const equalsIndex = arg.indexOf('=');
    const flag = equalsIndex >= 0 ? arg.slice(0, equalsIndex) : arg;
    if (valueFlags.has(flag)) {
      let value: string | undefined;
      if (equalsIndex >= 0) {
        value = arg.slice(equalsIndex + 1);
      } else {
        value = argv[index + 1];
        if (value === undefined || value.startsWith('--')) {
          throw new Error(`${flag} requires a value.`);
        }
        index += 1;
      }
      if (!value) throw new Error(`${flag} requires a value.`);
      valueFlags.get(flag)?.(value);
      continue;
    }
    throw new Error(`Unknown argument: ${arg}`);
  }
  return parsed;
}

function defaultWindowsWatchDir(): string | null {
  if (process.platform !== 'win32') return null;
  const localAppData = process.env.LOCALAPPDATA?.trim();
  if (localAppData) return path.join(localAppData, 'FortniteGame', 'Saved', 'Demos');
  const profile = process.env.USERPROFILE?.trim();
  return profile ? path.join(profile, 'AppData', 'Local', 'FortniteGame', 'Saved', 'Demos') : null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface CliIo {
  log?: (line: string) => void;
  warn?: (line: string) => void;
  error?: (line: string) => void;
}

export async function runCli(
  argv: string[],
  io: CliIo & { homeDir?: string } = {},
): Promise<number> {
  const log = io.log ?? ((line: string) => console.log(line));
  const warn = io.warn ?? ((line: string) => console.warn(line));
  const error = io.error ?? ((line: string) => console.error(line));

  let args: ParsedAgentArgs;
  try {
    args = parseAgentArgs(argv);
  } catch (parseError) {
    error(`Error: ${errorMessage(parseError)}`);
    error(agentUsage());
    return 1;
  }
  if (args.command === 'help') {
    log(agentUsage());
    return 0;
  }

  const store = new AgentStore(io.homeDir);
  try {
    switch (args.command) {
      case 'login': {
        const config = await store.loadConfig();
        const rawApiUrl = args.apiUrl ?? process.env.SMFB_API_URL?.trim() ?? config.apiUrl;
        if (!rawApiUrl) {
          throw new Error(
            'No API URL configured. Run "smfb-agent login --api-url <CloudFront AppUrl>" (see the AppUrl stack output).',
          );
        }
        const apiUrl = normalizeApiUrl(rawApiUrl);
        const credentials = await loginWithBrowser({
          apiUrl,
          noBrowser: args.noBrowser,
          log,
        });
        await store.saveConfig({ ...config, apiUrl: credentials.apiUrl });
        await store.saveCredentials(credentials);
        log(`Signed in${credentials.email ? ` as ${credentials.email}` : ''}.`);
        log(`Credentials saved to ${store.credentialsPath}.`);
        return 0;
      }

      case 'logout': {
        await store.clearCredentials();
        log('Signed out. Saved credentials were removed from this machine.');
        return 0;
      }

      case 'status': {
        const config = await store.loadConfig();
        const credentials = await store.loadCredentials();
        const state = await store.loadState();
        const entries = Object.values(state.files);
        const imported = entries.filter((entry) => entry.status === 'imported').length;
        const failed = entries.filter((entry) => entry.status === 'error').length;
        log(`Agent home: ${store.homeDir}`);
        log(`API URL: ${config.apiUrl ?? '(not configured — run login)'}`);
        log(`Watch folder: ${config.watchDir ?? '(not configured — pass --dir to watch)'}`);
        if (credentials) {
          log(`Signed in: ${credentials.email ?? '(email unavailable)'}`);
          log(`Token expires: ${new Date(credentials.expiresAt).toISOString()}`);
        } else {
          log('Signed in: no (run "smfb-agent login")');
        }
        log(`Tracked files: ${entries.length} (${imported} uploaded, ${failed} failed)`);
        return 0;
      }

      case 'watch': {
        const config = await store.loadConfig();
        const rawApiUrl = args.apiUrl ?? process.env.SMFB_API_URL?.trim() ?? config.apiUrl;
        if (!rawApiUrl) {
          throw new Error(
            'No API URL configured. Run "smfb-agent login --api-url <CloudFront AppUrl>" first.',
          );
        }
        const runtime = await fetchCloudConfig(rawApiUrl);
        const credentials = await store.loadCredentials();
        if (!credentials) {
          throw new AgentAuthError('Not signed in. Run "smfb-agent login" first.');
        }

        const rawDir = args.dir ?? process.env.SMFB_WATCH_DIR?.trim() ?? config.watchDir;
        const watchDir = rawDir ? path.resolve(rawDir) : defaultWindowsWatchDir();
        if (!watchDir) {
          throw new Error(
            'No replay folder configured. Pass --dir "<path to Fortnite Demos folder>" or set SMFB_WATCH_DIR.',
          );
        }
        const dirInfo = await stat(watchDir).catch(() => null);
        if (!dirInfo || !dirInfo.isDirectory()) {
          throw new Error(`Watch folder not found or not a directory: ${watchDir}`);
        }

        if (config.apiUrl !== runtime.apiUrl || config.watchDir !== watchDir) {
          await store.saveConfig({ ...config, apiUrl: runtime.apiUrl, watchDir });
        }

        const tokens = new CredentialsManager({ store, runtime });
        await tokens.getAccessToken();
        const api = new AgentApi({ apiUrl: runtime.apiUrl, tokens });
        const watcher = new RemoteReplayWatcher({
          watchDir,
          store,
          upload: (filePath, fileName, size) => api.importReplay(filePath, fileName, size),
          intervalMs: args.intervalMs,
          settleMs: args.settleMs,
          logger: { log, warn },
        });

        if (args.once) {
          const stats = await watcher.scan();
          return stats.failed > 0 ? 1 : 0;
        }

        const intervalLabel = `${Math.round((args.intervalMs ?? DEFAULT_INTERVAL_SECONDS * 1000) / 1000)}s`;
        const settleLabel = `${Math.round((args.settleMs ?? DEFAULT_SETTLE_SECONDS * 1000) / 1000)}s`;
        log(
          `Watching ${watchDir} every ${intervalLabel} (settle ${settleLabel})${credentials.email ? ` as ${credentials.email}` : ''}. Press Ctrl+C to stop.`,
        );
        watcher.start();
        await new Promise<void>((resolve) => {
          let stopping = false;
          const stop = (): void => {
            if (stopping) return;
            stopping = true;
            void watcher.stop().finally(resolve);
          };
          process.once('SIGINT', stop);
          process.once('SIGTERM', stop);
        });
        log('Stopped watching.');
        return 0;
      }
    }
  } catch (runError) {
    error(`Error: ${errorMessage(runError)}`);
    return 1;
  }
  return 0;
}

