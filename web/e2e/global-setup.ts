// Builds what the suite runs against, once per run, into a fresh directory under the OS temp dir:
// the web client (`web/dist`, as `make build` does), the `localaction` binary embedding it, and a
// browser bundle of the sync engine (support/engine-entry.ts). Workers find the binary and the
// bundle through environment variables set here. The returned function is the global teardown.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ENGINE_ENV } from './engine.ts';
import { BINARY_ENV } from './server.ts';

const webDir = resolve(import.meta.dirname, '..');
const repoRoot = resolve(webDir, '..');

function run(cwd: string, command: string, ...args: string[]): void {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', stdio: 'pipe' });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed:\n${result.stdout}${result.stderr}`);
  }
}

export default function globalSetup(): () => void {
  const dir = mkdtempSync(join(tmpdir(), 'localaction-e2e-build-'));
  const teardown = (): void => rmSync(dir, { recursive: true, force: true });
  try {
    const binary = join(dir, 'localaction');
    const engine = join(dir, 'engine.js');
    run(webDir, 'bun', 'run', 'build');
    run(repoRoot, process.env['GO'] ?? 'go', 'build', '-o', binary, './cmd/localaction');
    run(
      webDir,
      'bun',
      'build',
      'e2e/support/engine-entry.ts',
      '--target=browser',
      '--format=iife',
      `--outfile=${engine}`,
    );
    process.env[BINARY_ENV] = binary;
    process.env[ENGINE_ENV] = engine;
  } catch (error) {
    teardown();
    throw error;
  }
  return teardown;
}
