import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveDotnetPath } from '../src/parser.js';

const existsIn =
  (...files: string[]) =>
  (candidate: string): boolean =>
    files.includes(candidate);

const homeDotnet = path.join('/home/tester', '.dotnet', 'dotnet');

describe('resolveDotnetPath', () => {
  it('prefers an explicit DROPLENS_DOTNET override', () => {
    expect(
      resolveDotnetPath(
        { DROPLENS_DOTNET: '/custom/dotnet', DOTNET_ROOT: '/other' },
        'linux',
        '/home/tester',
        existsIn('/custom/dotnet', '/other/dotnet', homeDotnet, '/usr/share/dotnet/dotnet'),
      ),
    ).toBe('/custom/dotnet');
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
        { DROPLENS_DOTNET: '   ', DOTNET_ROOT: '  ' },
        'linux',
        '/home/tester',
        existsIn(homeDotnet),
      ),
    ).toBe(homeDotnet);
  });
});
