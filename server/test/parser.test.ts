import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DotnetReplayDecoder, ReplayDecodeError, resolveDotnetPath } from '../src/parser.js';

const existsIn =
  (...files: string[]) =>
  (candidate: string): boolean =>
    files.includes(candidate);

const homeDotnet = path.join('/home/tester', '.dotnet', 'dotnet');

describe('resolveDotnetPath', () => {
  it('prefers an explicit SMFB_DOTNET override', () => {
    expect(
      resolveDotnetPath(
        { SMFB_DOTNET: '/custom/dotnet', DOTNET_ROOT: '/other' },
        'linux',
        '/home/tester',
        existsIn('/custom/dotnet', '/other/dotnet', homeDotnet, '/usr/share/dotnet/dotnet'),
      ),
    ).toBe('/custom/dotnet');
  });

  it('still accepts the legacy DROPLENS_DOTNET variable as a fallback', () => {
    expect(
      resolveDotnetPath(
        { DROPLENS_DOTNET: '/legacy/dotnet' },
        'linux',
        '/home/tester',
        existsIn('/legacy/dotnet', homeDotnet),
      ),
    ).toBe('/legacy/dotnet');
  });

  it('uses DOTNET_ROOT before home and system locations', () => {
    expect(
      resolveDotnetPath(
        { DOTNET_ROOT: '/other/' },
        'linux',
        '/home/tester',
        existsIn('/other/dotnet', homeDotnet, '/usr/share/dotnet/dotnet'),
      ),
    ).toBe('/other/dotnet');
  });

  it('finds a dotnet-install.sh install in ~/.dotnet without any env vars', () => {
    expect(
      resolveDotnetPath({}, 'linux', '/home/tester', existsIn(homeDotnet, '/usr/share/dotnet/dotnet')),
    ).toBe(homeDotnet);
  });

  it('finds system-wide Linux installs', () => {
    for (const root of ['/usr/share/dotnet', '/usr/local/share/dotnet', '/usr/lib/dotnet', '/opt/dotnet']) {
      const candidate = path.join(root, 'dotnet');
      expect(resolveDotnetPath({}, 'linux', '/home/tester', existsIn(candidate))).toBe(candidate);
    }
  });

  it('skips DOTNET_ROOT when the binary is not actually there', () => {
    expect(
      resolveDotnetPath({ DOTNET_ROOT: '/missing' }, 'linux', '/home/tester', existsIn('/usr/share/dotnet/dotnet')),
    ).toBe('/usr/share/dotnet/dotnet');
  });

  it('uses Program Files on Windows', () => {
    const expected = path.join('/Program Files', 'dotnet', 'dotnet.exe');
    expect(
      resolveDotnetPath(
        { ProgramFiles: '/Program Files' },
        'win32',
        '/Users/tester',
        existsIn(expected),
      ),
    ).toBe(expected);
  });

  it('falls back to dotnet on PATH when no known location exists', () => {
    expect(resolveDotnetPath({}, 'linux', '/home/tester', () => false)).toBe('dotnet');
    expect(resolveDotnetPath({}, 'win32', '/Users/tester', () => false)).toBe('dotnet.exe');
  });

  it('ignores blank env values', () => {
    expect(
      resolveDotnetPath(
        { SMFB_DOTNET: '   ', DOTNET_ROOT: '  ' },
        'linux',
        '/home/tester',
        existsIn(homeDotnet),
      ),
    ).toBe(homeDotnet);
  });
});

describe('DotnetReplayDecoder', () => {
  it('stops a hung decoder after the timeout and reports a readable error', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'smfb-decoder-'));
    try {
      // Use Node itself as a stand-in for dotnet: this script never exits.
      const hangingScript = path.join(dir, 'hang.js');
      const replayPath = path.join(dir, 'hang.replay');
      await writeFile(hangingScript, 'setInterval(() => {}, 1000);\n');
      await writeFile(replayPath, 'not a real replay');

      const decoder = new DotnetReplayDecoder(process.execPath, hangingScript, 200);
      const started = Date.now();
      const error = await decoder.decode(replayPath).then(
        () => null,
        (reason: unknown) => reason,
      );

      expect(error).toBeInstanceOf(ReplayDecodeError);
      expect((error as Error).message).toMatch(/stopped after 200 ms without finishing/);
      expect(Date.now() - started).toBeLessThan(5000);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('parses the decoder JSON output when the child exits cleanly', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'smfb-decoder-'));
    try {
      const okScript = path.join(dir, 'ok.js');
      const replayPath = path.join(dir, 'ok.replay');
      await writeFile(
        okScript,
        'process.stdout.write(JSON.stringify({ replay: { gameSessionId: "abc" }, players: [] }));\n',
      );
      await writeFile(replayPath, 'not a real replay');

      const decoder = new DotnetReplayDecoder(process.execPath, okScript, 5000);
      const payload = await decoder.decode(replayPath);
      expect(payload.replay.gameSessionId).toBe('abc');
      expect(payload.players).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
