// Builds what the suite runs against, once per run: the web client (`web/dist`, as `make build`
// does), then the `localaction` binary embedding it into a fresh directory under the OS temp dir.
// Workers find the binary through an environment variable set here. The returned function is the
// global teardown.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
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
    run(webDir, 'bun', 'run', 'build');
    run(repoRoot, process.env['GO'] ?? 'go', 'build', '-o', binary, './cmd/localaction');
    process.env[BINARY_ENV] = binary;
  } catch (error) {
    teardown();
    throw error;
  }
  return teardown;
}
