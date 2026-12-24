import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export interface AgentConfig {
  apiUrl?: string;
  watchDir?: string;
}

export interface AgentCredentials {
  apiUrl: string;
  accessToken: string;
  idToken: string;
  refreshToken: string;
  /** Unix epoch milliseconds when the access token expires. */
  expiresAt: number;
  email: string | null;
}

export interface WatchedUploadState {
  path: string;
  fileName: string;
  size: number;
  mtimeMs: number;
  matchId: string | null;
  status: 'imported' | 'error';
  error: string | null;
  attempts: number;
  lastAttemptAt: string;
}

export interface AgentState {
  version: 1;
  files: Record<string, WatchedUploadState>;
}

export interface AgentDaemonInfo {
  pid: number;
  startedAt: string;
  watchDir: string;
  apiUrl: string;
}

export function agentHomeDir(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.SMFB_AGENT_HOME?.trim();
  return override ? path.resolve(override) : path.join(os.homedir(), '.smfb');
}

function isEnoent(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === 'ENOENT';
}

/**
 * Local agent files live under ~/.smfb (or $SMFB_AGENT_HOME):
 *   config.json       - API URL and optional watch folder
 *   credentials.json  - Cognito OAuth tokens (mode 0600)
 *   state.json        - per-file upload history for the watcher
 */
export class AgentStore {
  readonly homeDir: string;
  readonly configPath: string;
  readonly credentialsPath: string;
  readonly statePath: string;
  readonly pidPath: string;
  readonly logPath: string;

  constructor(homeDir: string = agentHomeDir()) {
    this.homeDir = path.resolve(homeDir);
    this.configPath = path.join(this.homeDir, 'config.json');
    this.credentialsPath = path.join(this.homeDir, 'credentials.json');
    this.statePath = path.join(this.homeDir, 'state.json');
    this.pidPath = path.join(this.homeDir, 'agent.pid');
    this.logPath = path.join(this.homeDir, 'agent.log');
  }

  async ensureHome(): Promise<void> {
    await mkdir(this.homeDir, { recursive: true, mode: 0o700 });
  }

  private async readJson<T>(filePath: string): Promise<T | null> {
    try {
      const raw = await readFile(filePath, 'utf8');
      return JSON.parse(raw) as T;
    } catch (error) {
      if (isEnoent(error)) return null;
      throw error;
    }
  }

  private async writeJson(filePath: string, value: unknown, mode: number): Promise<void> {
    await this.ensureHome();
    await writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, { mode });
    try {
      await chmod(filePath, mode);
    } catch {
      // Windows does not enforce POSIX modes.
    }
  }

  async loadConfig(): Promise<AgentConfig> {
    try {
      const config = await this.readJson<AgentConfig>(this.configPath);
      return config && typeof config === 'object' ? config : {};
    } catch {
      return {};
    }
  }

  async saveConfig(config: AgentConfig): Promise<void> {
    await this.writeJson(this.configPath, config, 0o600);
  }

  async loadCredentials(): Promise<AgentCredentials | null> {
    try {
      const value = await this.readJson<Partial<AgentCredentials>>(this.credentialsPath);
      if (!value || typeof value !== 'object') return null;
      if (typeof value.apiUrl !== 'string' || !value.apiUrl) return null;
      if (typeof value.accessToken !== 'string' || !value.accessToken) return null;
      return {
        apiUrl: value.apiUrl,
        accessToken: value.accessToken,
        idToken: typeof value.idToken === 'string' ? value.idToken : '',
        refreshToken: typeof value.refreshToken === 'string' ? value.refreshToken : '',
        expiresAt: typeof value.expiresAt === 'number' ? value.expiresAt : 0,
        email: typeof value.email === 'string' ? value.email : null,
      };
    } catch {
      return null;
    }
  }

  async saveCredentials(credentials: AgentCredentials): Promise<void> {
    await this.writeJson(this.credentialsPath, credentials, 0o600);
  }

  async clearCredentials(): Promise<void> {
    await rm(this.credentialsPath, { force: true });
  }

  async loadState(): Promise<AgentState> {
    try {
      const state = await this.readJson<Partial<AgentState>>(this.statePath);
      if (!state || typeof state !== 'object' || !state.files || typeof state.files !== 'object') {
        return { version: 1, files: {} };
      }
      return { version: 1, files: state.files as Record<string, WatchedUploadState> };
    } catch {
      // A corrupt state file should never block uploads; cloud-side fingerprint
      // dedupe protects against re-uploading an already-known match.
      return { version: 1, files: {} };
    }
  }

  async saveState(state: AgentState): Promise<void> {
    await this.writeJson(this.statePath, state, 0o600);
  }

  async loadDaemon(): Promise<AgentDaemonInfo | null> {
    try {
      const value = await this.readJson<Partial<AgentDaemonInfo>>(this.pidPath);
      if (!value || typeof value.pid !== 'number' || !Number.isInteger(value.pid) || value.pid <= 0) return null;
      return {
        pid: value.pid,
        startedAt: typeof value.startedAt === 'string' ? value.startedAt : '',
        watchDir: typeof value.watchDir === 'string' ? value.watchDir : '',
        apiUrl: typeof value.apiUrl === 'string' ? value.apiUrl : '',
      };
    } catch {
      return null;
    }
  }

  async saveDaemon(info: AgentDaemonInfo): Promise<void> {
    await this.writeJson(this.pidPath, info, 0o600);
  }

  async clearDaemon(): Promise<void> {
    await rm(this.pidPath, { force: true });
  }
}
