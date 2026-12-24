#!/usr/bin/env node
/**
 * Builds a standalone `smfb-agent` executable for the current OS using
 * esbuild + Node's Single Executable Applications (SEA) support.
 *
 * Run on the target OS (Windows builds smfb-agent.exe, macOS/Linux build
 * smfb-agent). Requires Node 22.12+ and the repo's dev dependencies.
 *
 * Usage:
 *   npm run build:agent-exe
 *   npm run build:agent-exe -- --output dist-agent/smfb-agent-custom
 */
import { spawnSync } from 'node:child_process';
import { access, chmod, copyFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'dist-agent');

function parseArgs(argv) {
  let output = '';
  let nodeBinary = process.execPath;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '-h' || arg === '--help') {
      console.log('Usage: npm run build:agent-exe -- [--output <path>] [--node-binary <path>]');
      process.exit(0);
    }
    if (arg === '--output') {
      output = argv[++index] ?? '';
      if (!output) throw new Error('--output requires a path.');
      continue;
    }
    if (arg === '--node-binary') {
      nodeBinary = argv[++index] ?? '';
      if (!nodeBinary) throw new Error('--node-binary requires a path.');
      continue;
    }
    throw new Error(`Unknown argument: ${arg}`);
  }
  return { output, nodeBinary };
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} exited with code ${result.status}`);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const targetNode = path.resolve(args.nodeBinary);
  await access(targetNode);
  const isWindowsTarget = targetNode.toLowerCase().endsWith('.exe');
  const executable = args.output
    ? path.resolve(args.output)
    : path.join(outDir, isWindowsTarget ? 'smfb-agent.exe' : 'smfb-agent');

  await mkdir(outDir, { recursive: true });
  await mkdir(path.dirname(executable), { recursive: true });

  const bundlePath = path.join(outDir, 'smfb-agent.cjs');
  await build({
    entryPoints: [path.join(root, 'server/src/agent/bin.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    outfile: bundlePath,
    logLevel: 'warning',
  });

  const blobPath = path.join(outDir, 'smfb-agent.blob');
  const seaConfigPath = path.join(outDir, 'sea-config.json');
  await writeFile(
    seaConfigPath,
    JSON.stringify(
      {
        main: path.relative(root, bundlePath).split(path.sep).join('/'),
        output: path.relative(root, blobPath).split(path.sep).join('/'),
        disableExperimentalSEAWarning: true,
      },
      null,
      2,
    ),
  );
  await rm(blobPath, { force: true });
  run(process.execPath, ['--experimental-sea-config', seaConfigPath], { cwd: root });

  // Build at a temporary path then atomically replace the destination so
  // rebuilds work on Linux/macOS even while an older agent executable is running.
  const tempExecutable = `${executable}.building-${process.pid}`;
  try {
    await copyFile(targetNode, tempExecutable);
    if (process.platform === 'darwin') {
      spawnSync('codesign', ['--remove-signature', tempExecutable], { stdio: 'inherit' });
    }

    const { inject } = await import('postject');
    await inject(tempExecutable, 'NODE_SEA_BLOB', await readFile(blobPath), {
      sentinelFuse: 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
      machoSegmentName: 'NODE_SEA',
      overwrite: true,
    });

    if (isWindowsTarget) {
      // Node SEA currently only supports injection on the host platform; this
      // guard catches accidental cross-builds that produce an unusable binary.
      if (process.platform !== 'win32') {
        console.warn(
          'Warning: built a .exe using a non-Windows Node SEA runtime. Test the executable on Windows before distributing it.',
        );
      }
    } else {
      await chmod(tempExecutable, 0o755);
    }
    if (process.platform === 'darwin') {
      run('codesign', ['--sign', '-', tempExecutable]);
    }
    try {
      await rename(tempExecutable, executable);
    } catch (renameError) {
      if (['EPERM', 'EBUSY', 'EACCES'].includes(renameError?.code)) {
        throw new Error(
          `Could not replace ${path.relative(root, executable)}; stop any running smfb-agent process and rebuild.`,
        );
      }
      throw renameError;
    }
  } catch (error) {
    await rm(tempExecutable, { force: true }).catch(() => undefined);
    throw error;
  }

  console.log(`Built ${path.relative(root, executable)}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
