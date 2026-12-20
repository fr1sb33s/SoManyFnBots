import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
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

/**
 * Runs the C# decoder (`parser/Program.cs`) against a replay file.
 */
export class DotnetReplayDecoder implements ReplayDecoder {
  constructor(
    private readonly dotnetPath: string,
    private readonly dllPath: string,
  ) {}

  decode(replayPath: string): Promise<RawReplayPayload> {
    if (!existsSync(this.dllPath)) {
      return Promise.reject(
        new ReplayDecodeError(
          'The replay decoder has not been built yet. Run "npm run build:parser" and restart the server.',
        ),
      );
    }

    return new Promise<RawReplayPayload>((resolve, reject) => {
      const child = spawn(this.dotnetPath, [this.dllPath, replayPath], {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });

      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      let stdoutBytes = 0;
      let stderrBytes = 0;
      let settled = false;

      const fail = (error: ReplayDecodeError) => {
        if (settled) return;
        settled = true;
        reject(error);
      };

      child.stdout.on('data', (chunk: Buffer) => {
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
        if (stderrBytes < 16_384) {
          stderr.push(chunk);
          stderrBytes += chunk.length;
        }
      });

      child.on('error', (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') {
          fail(
            new ReplayDecodeError(
              'The .NET runtime was not found. Install the .NET 10 SDK (https://dotnet.microsoft.com/download) and restart the server.',
            ),
          );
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
          resolve(payload);
        } catch {
          fail(new ReplayDecodeError('The decoder returned a result that could not be read.'));
        }
      });
    });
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
