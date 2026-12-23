import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { RawReplayPayload } from './types.js';

export class ReplayDecodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReplayDecodeError';
  }
}

export interface ReplayDecoder {
  decode(replayPath: string): Promise<RawReplayPayload>;
}

const MAX_OUTPUT_BYTES = 128 * 1024 * 1024;

/** Stop a decoder that never finishes so one bad replay cannot stall the import queue. */
export const DEFAULT_DECODE_TIMEOUT_MS = 30_000;

/**
 * Finds the `dotnet` executable.
 *
 * Resolution order:
 * 1. `SMFB_DOTNET` (explicit override, full path; legacy `DROPLENS_DOTNET` still accepted)
 * 2. `DOTNET_ROOT` (dotnet-install.sh style installs)
 * 3. Well-known install folders: `~/.dotnet`, then system-wide locations
 *    (`/usr/share/dotnet`, `/usr/local/share/dotnet`, …) or Program Files on Windows
 * 4. `dotnet` from `PATH`
 *
 * This lets the server work after a normal SDK/runtime install or a
 * dotnet-install.sh install into the home folder, without extra env vars.
 */
export function resolveDotnetPath(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  homeDir: string = os.homedir(),
  fileExists: (candidate: string) => boolean = existsSync,
): string {
  const exeName = platform === 'win32' ? 'dotnet.exe' : 'dotnet';

  const explicit = env.SMFB_DOTNET?.trim() || env.DROPLENS_DOTNET?.trim();
  if (explicit) return explicit;

  const roots: string[] = [];
  const dotnetRoot = env.DOTNET_ROOT?.trim();
  if (dotnetRoot) roots.push(dotnetRoot);
  roots.push(path.join(homeDir, '.dotnet'));

  if (platform === 'win32') {
    for (const key of ['ProgramFiles', 'ProgramFiles(x86)']) {
      const programFiles = env[key]?.trim();
      if (programFiles) roots.push(path.join(programFiles, 'dotnet'));
    }
  } else {
    roots.push('/usr/share/dotnet', '/usr/local/share/dotnet', '/usr/lib/dotnet', '/opt/dotnet');
  }

  for (const root of roots) {
    const candidate = path.join(root, exeName);
    if (fileExists(candidate)) return candidate;
  }

  return exeName;
}

function spawnDecoderProcess(
  command: string,
  args: string[],
  timeoutMs: number,
  missingRuntimeMessage: string,
): Promise<RawReplayPayload> {
  return new Promise<RawReplayPayload>((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let settled = false;
    let timer: NodeJS.Timeout | undefined;

    const clearTimer = () => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
    };

    const fail = (error: ReplayDecodeError) => {
      if (settled) return;
      settled = true;
      clearTimer();
      reject(error);
    };

    timer = setTimeout(() => {
      child.kill('SIGKILL');
      const limit =
        timeoutMs >= 1000 ? `${Math.round(timeoutMs / 1000)} seconds` : `${timeoutMs} ms`;
      fail(
        new ReplayDecodeError(
          `The decoder was stopped after ${limit} without finishing. The replay may be damaged or use a format the decoder cannot handle yet.`,
        ),
      );
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      if (settled) return;
      stdoutBytes += chunk.length;
      if (stdoutBytes > MAX_OUTPUT_BYTES) {
        child.kill();
        fail(new ReplayDecodeError('The decoder produced more data than expected.'));
        return;
      }
      stdout.push(chunk);
    });

    child.stderr.on('data', (chunk: Buffer) => {
      // Only keep the first chunk(s); error output from the decoder is one line.
      if (!settled && stderrBytes < 16_384) {
        stderr.push(chunk);
        stderrBytes += chunk.length;
      }
    });

    child.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') {
        fail(new ReplayDecodeError(missingRuntimeMessage));
        return;
      }
      fail(new ReplayDecodeError(`Could not start the replay decoder: ${error.message}`));
    });

    child.on('close', (code) => {
      if (settled) return;

      if (code !== 0) {
        let detail = Buffer.concat(stderr).toString('utf8').trim();
        // Collapse multi-line output (e.g. runtime stack traces) into one line.
        detail = detail.split(/\r?\n/).filter(Boolean)[0] ?? '';
        detail = detail.replace(/^Could not decode replay:\s*/i, '');
        fail(
          new ReplayDecodeError(
            detail ? `This replay could not be decoded: ${sanitizeError(detail)}` : 'This replay could not be decoded.',
          ),
        );
        return;
      }

      try {
        const text = Buffer.concat(stdout).toString('utf8');
        const payload = JSON.parse(text) as RawReplayPayload;
        if (!payload || typeof payload !== 'object' || !payload.replay || !Array.isArray(payload.players)) {
          fail(new ReplayDecodeError('The decoder returned an unexpected result.'));
          return;
        }
        settled = true;
        clearTimer();
        resolve(payload);
      } catch {
        fail(new ReplayDecodeError('The decoder returned a result that could not be read.'));
      }
    });
  });
}

/**
 * Runs the C# decoder (`parser/Program.cs`) through the `dotnet` host and a
 * framework-dependent DLL. Used by the local/self-hosted server.
 */
export class DotnetReplayDecoder implements ReplayDecoder {
  constructor(
    private readonly dotnetPath: string,
    private readonly dllPath: string,
    private readonly timeoutMs: number = DEFAULT_DECODE_TIMEOUT_MS,
  ) {}

  decode(replayPath: string): Promise<RawReplayPayload> {
    if (!existsSync(this.dllPath)) {
      return Promise.reject(
        new ReplayDecodeError(
          'The replay decoder has not been built yet. Run "npm run build:parser" and restart the server.',
        ),
      );
    }

    return spawnDecoderProcess(
      this.dotnetPath,
      [this.dllPath, replayPath],
      this.timeoutMs,
      'The .NET runtime was not found (looked on PATH and in the usual install folders such as ~/.dotnet and /usr/share/dotnet). Install the .NET 10 SDK (https://dotnet.microsoft.com/download) and restart the server, or set SMFB_DOTNET to the full path of dotnet.',
    );
  }
}

/**
 * Runs a self-contained published decoder executable directly (used by the
 * cloud Lambda image so it does not need a system .NET runtime).
 */
export class ExecutableReplayDecoder implements ReplayDecoder {
  constructor(
    private readonly executablePath: string,
    private readonly timeoutMs: number = DEFAULT_DECODE_TIMEOUT_MS,
  ) {}

  decode(replayPath: string): Promise<RawReplayPayload> {
    if (!existsSync(this.executablePath)) {
      return Promise.reject(new ReplayDecodeError('The replay decoder executable was not found.'));
    }
    return spawnDecoderProcess(
      this.executablePath,
      [replayPath],
      this.timeoutMs,
      'The replay decoder executable was not found.',
    );
  }
}

function sanitizeError(message: string): string {
  // Do not leak absolute file paths from the host into API responses.
  return message
    .replace(/\s*\(Parameter '[^']+'\)/g, '')
    .replace(/[A-Za-z]:\\[^\s"']+/g, '<path>')
    .replace(/\/(?:home|Users|tmp|var|mnt)\/[^\s"']+/g, '<path>')
    .slice(0, 300);
}
