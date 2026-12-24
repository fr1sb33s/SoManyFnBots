import { spawn } from 'node:child_process';
import { closeSync, existsSync, openSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { AgentApi } from './api.js';
import {
  AgentAuthError,
  CredentialsManager,
  fetchCloudConfig,
  loginWithBrowser,
  normalizeApiUrl,
} from './auth.js';
import { AgentStore, type AgentConfig } from './home.js';
import { RemoteReplayWatcher } from './watcher.js';

const DEFAULT_INTERVAL_SECONDS = 60;
const DEFAULT_SETTLE_SECONDS = 30;

type AgentCommand = 'login' | 'logout' | 'status' | 'watch' | 'start' | 'stop';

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
  status  Show the configured API, signed-in account, daemon, and watcher state
  watch   Watch your Fortnite Demos folder and auto-upload new replays (foreground)
  start   Start "watch" in the background (detached; logs to ~/.smfb/agent.log)
  stop    Stop the background watcher

Options:
  --api-url <url>        Cloud app URL (CloudFront AppUrl from stack outputs)
  --dir <path>           Fortnite Demos folder for "watch"/"start" (or SMFB_WATCH_DIR)
  --interval <seconds>   Poll interval for "watch"/"start" (default ${DEFAULT_INTERVAL_SECONDS})
  --settle <seconds>     Wait after last file change before uploading (default ${DEFAULT_SETTLE_SECONDS})
  --once                 Scan once and exit (for cron / Windows Task Scheduler with "watch")
  --no-browser           On "login", print the sign-in URL instead of opening a browser
  -h, --help             Show this help

Examples:
  smfb-agent login --api-url "https://<your-cloudfront-domain>"
  smfb-agent start --dir "C:\\Users\\You\\AppData\\Local\\FortniteGame\\Saved\\Demos"
  smfb-agent status
  smfb-agent stop
  smfb-agent watch --dir "/mnt/c/Users/You/AppData/Local/FortniteGame/Saved/Demos" --once

State, credentials, logs, and the daemon PID file live under ~/.smfb (override with SMFB_AGENT_HOME).`;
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
  if (
    command !== 'login' &&
    command !== 'logout' &&
    command !== 'status' &&
    command !== 'watch' &&
    command !== 'start' &&
    command !== 'stop'
  ) {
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

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

async function logTail(logPath: string, lines = 8): Promise<string> {
  try {
    const content = await readFile(logPath, 'utf8');
    const all = content.trimEnd().split(/\r?\n/);
    return all.slice(-lines).join('\n');
  } catch {
    return '';
  }
}

/**
 * Builds the command that re-invokes this CLI's `watch` command. In dev /
 * `npm run agent` it is `node <dist>/agent/bin.js`; in a standalone SEA
 * executable process.execPath is the executable itself.
 */
export function spawnAgentCommand(childArgs: string[]): { command: string; args: string[] } {
  const script = process.argv[1];
  if (script && /\.(?:[cm]?js)$/i.test(script) && existsSync(script)) {
    return { command: process.execPath, args: [script, ...childArgs] };
  }
  return { command: process.execPath, args: childArgs };
}

async function resolveWatchTarget(
  args: ParsedAgentArgs,
  store: AgentStore,
  config: AgentConfig,
): Promise<{
  runtime: Awaited<ReturnType<typeof fetchCloudConfig>>;
  credentials: NonNullable<Awaited<ReturnType<AgentStore['loadCredentials']>>>;
  watchDir: string;
}> {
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
  return { runtime, credentials, watchDir };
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
        const daemon = await store.loadDaemon();
        if (daemon && isProcessAlive(daemon.pid)) {
          log(`Note: background watcher is still running (PID ${daemon.pid}); stop it with "smfb-agent stop".`);
        }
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
        const daemon = await store.loadDaemon();
        log(`Agent home: ${store.homeDir}`);
        log(`API URL: ${config.apiUrl ?? '(not configured — run login)'}`);
        log(`Watch folder: ${config.watchDir ?? '(not configured — pass --dir to watch)'}`);
        if (credentials) {
          log(`Signed in: ${credentials.email ?? '(email unavailable)'}`);
          log(`Token expires: ${new Date(credentials.expiresAt).toISOString()}`);
        } else {
          log('Signed in: no (run "smfb-agent login")');
        }
        if (daemon && isProcessAlive(daemon.pid)) {
          log(`Watcher: running in background (PID ${daemon.pid}, started ${daemon.startedAt})`);
          log(`Log: ${store.logPath}`);
        } else {
          log(
            daemon
              ? `Watcher: not running (stale PID file ${daemon.pid}; run "smfb-agent start")`
              : 'Watcher: not running',
          );
        }
        log(`Tracked files: ${entries.length} (${imported} uploaded, ${failed} failed)`);
        return 0;
      }

      case 'start': {
        if (args.once) {
          throw new Error('--once cannot be used with "start"; use "watch --once" for cron/scheduled runs.');
        }
        const config = await store.loadConfig();
        const { runtime, watchDir } = await resolveWatchTarget(args, store, config);
        const existing = await store.loadDaemon();
        if (existing && isProcessAlive(existing.pid)) {
          throw new Error(
            `Background watcher is already running (PID ${existing.pid}). Run "smfb-agent stop" first.`,
          );
        }
        if (existing) await store.clearDaemon();
        await store.saveConfig({ ...config, apiUrl: runtime.apiUrl, watchDir });
        await store.ensureHome();

        const childArgs = ['watch', '--api-url', runtime.apiUrl, '--dir', watchDir];
        if (args.intervalMs !== undefined) childArgs.push('--interval', String(args.intervalMs / 1000));
        if (args.settleMs !== undefined) childArgs.push('--settle', String(args.settleMs / 1000));
        const launch = spawnAgentCommand(childArgs);
        const logFd = openSync(store.logPath, 'a', 0o600);
        let child: ReturnType<typeof spawn>;
        try {
          child = spawn(launch.command, launch.args, {
            detached: true,
            stdio: ['ignore', logFd, logFd],
            windowsHide: true,
            env: { ...process.env, SMFB_AGENT_HOME: store.homeDir, SMFB_AGENT_BACKGROUND: '1' },
          });
          const spawnError = await new Promise<Error | null>((resolve) => {
            child.once('error', resolve);
            child.once('spawn', () => resolve(null));
          });
          if (spawnError) throw new Error(`Could not start background watcher: ${spawnError.message}`);
        } finally {
          closeSync(logFd);
        }
        if (!child.pid) throw new Error(`Could not start background watcher. Check ${store.logPath}.`);
        await store.saveDaemon({
          pid: child.pid,
          startedAt: new Date().toISOString(),
          watchDir,
          apiUrl: runtime.apiUrl,
        });
        child.unref();

        // Catch immediate failures (e.g. expired refresh token, missing folder).
        await sleep(600);
        if (!isProcessAlive(child.pid)) {
          await store.clearDaemon();
          const tail = await logTail(store.logPath);
          throw new Error(
            `Background watcher exited immediately.${tail ? `\nLast log lines:\n${tail}` : ''}\nLog: ${store.logPath}`,
          );
        }
        log(`Watcher started in the background (PID ${child.pid}).`);
        log(`Watching: ${watchDir}`);
        log(`Log: ${store.logPath}`);
        log('Stop it with: smfb-agent stop');
        return 0;
      }

      case 'stop': {
        const daemon = await store.loadDaemon();
        if (!daemon) {
          log('Watcher is not running (no PID file).');
          return 0;
        }
        if (!isProcessAlive(daemon.pid)) {
          await store.clearDaemon();
          log(`Watcher is not running (removed stale PID file for PID ${daemon.pid}).`);
          return 0;
        }
        try {
          process.kill(daemon.pid, 'SIGTERM');
        } catch (killError) {
          if ((killError as NodeJS.ErrnoException).code !== 'ESRCH') throw killError;
        }
        const deadline = Date.now() + 5_000;
        while (Date.now() < deadline && isProcessAlive(daemon.pid)) await sleep(100);
        if (isProcessAlive(daemon.pid)) {
          try {
            process.kill(daemon.pid, 'SIGKILL');
          } catch (killError) {
            if ((killError as NodeJS.ErrnoException).code !== 'ESRCH') throw killError;
          }
          await sleep(200);
        }
        await store.clearDaemon();
        if (isProcessAlive(daemon.pid)) {
          throw new Error(`Could not stop background watcher (PID ${daemon.pid}). Stop it manually.`);
        }
        log(`Stopped background watcher (PID ${daemon.pid}).`);
        return 0;
      }

      case 'watch': {
        const config = await store.loadConfig();
        const { runtime, credentials, watchDir } = await resolveWatchTarget(args, store, config);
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
