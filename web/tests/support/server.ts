// Harness for the real Go server: builds `cmd/localaction` once per test process (with `-tags
// noassets`, so no web build is needed), then starts `localaction serve` on an OS-allocated port
// with a throwaway database under the OS temp dir.
//
// Cleanup: `stop()` ends each server (tests call it in afterEach), `shutdownServers()` runs after
// the whole run (preload.ts) and removes the binary, and every server sits behind a shell watchdog
// that stops it when this process's end of its stdin pipe closes — so a test run that crashes or is
// killed (bun test fires no exit hooks) leaves no server behind.
import type { Subprocess } from 'bun';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { PushRequest, PushResponse, Snapshot } from '../../src/contract.ts';

const repoRoot = resolve(import.meta.dir, '../../..');
const servers = new Set<() => Promise<void>>();
let binDir: string | undefined;
let binary: Promise<string> | undefined;

/**
 * Runs `$@` in the background; at EOF on stdin stops it, then removes `$SERVER_DIR`. The shell lets
 * go of stdout and stderr so the pipes close as soon as the server exits.
 */
const WATCHDOG =
  '"$@" </dev/null & child=$!; exec >/dev/null 2>&1; read -r _; kill -TERM "$child"; ' +
  'wait "$child"; rm -rf "$SERVER_DIR"';

/** Builds the server binary into a temp dir, once per test process. */
export function serverBinary(): Promise<string> {
  binary ??= (async () => {
    binDir = mkdtempSync(join(tmpdir(), 'localaction-web-test-bin-'));
    const bin = join(binDir, 'localaction');
    const build = Bun.spawn(
      [process.env.GO ?? 'go', 'build', '-tags', 'noassets', '-o', bin, './cmd/localaction'],
      { cwd: repoRoot, stdout: 'ignore', stderr: 'pipe' },
    );
    if ((await build.exited) !== 0) {
      throw new Error(`go build failed:\n${await new Response(build.stderr).text()}`);
    }
    return bin;
  })();
  return binary;
}

/** Stops every server still running and removes the binary (end of the test run). */
export async function shutdownServers(): Promise<void> {
  await Promise.all([...servers].map((stop) => stop()));
  if (binDir) rmSync(binDir, { recursive: true, force: true });
  binDir = undefined;
  binary = undefined;
}

export interface TestServer {
  /** Base URL, e.g. `http://127.0.0.1:43211/`. */
  url: string;
  token: string;
  /** `GET /api/v1/snapshot`. */
  snapshot(): Promise<Snapshot>;
  /** `POST /api/v1/push`, for setting up server state outside an engine. */
  push(request: PushRequest): Promise<PushResponse>;
  stop(): Promise<void>;
}

/** Drains a pipe in the background, keeping its text for error reports. */
function collect(stream: ReadableStream<Uint8Array>): { text(): string } {
  let text = '';
  void (async () => {
    const decoder = new TextDecoder();
    for await (const chunk of stream) text += decoder.decode(chunk, { stream: true });
  })().catch(() => {});
  return { text: () => text };
}

/** Reads stdout up to the first newline; the rest is drained in the background. */
async function firstLine(stdout: ReadableStream<Uint8Array>, timeoutMs: number): Promise<string> {
  const reader = stdout.getReader();
  const decoder = new TextDecoder();
  let text = '';
  const timer = setTimeout(() => void reader.cancel(), timeoutMs);
  try {
    while (!text.includes('\n')) {
      const chunk = await reader.read();
      if (chunk.done) throw new Error(`server did not report listening; stdout: ${text}`);
      text += decoder.decode(chunk.value, { stream: true });
    }
  } finally {
    clearTimeout(timer);
  }
  void (async () => {
    while (!(await reader.read()).done) {
      // discard
    }
  })().catch(() => {});
  return text.slice(0, text.indexOf('\n'));
}

/** Starts a fresh server with its own throwaway database and token. */
export async function startServer(): Promise<TestServer> {
  const bin = await serverBinary();
  const dir = mkdtempSync(join(tmpdir(), 'localaction-web-test-'));
  const token = crypto.randomUUID();
  const serve = [bin, 'serve', '--addr', '127.0.0.1:0', '--db', join(dir, 'db.sqlite')];
  const proc: Subprocess<'pipe', 'pipe', 'pipe'> = Bun.spawn(
    ['sh', '-c', WATCHDOG, 'sh', ...serve, '--token', token],
    { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe', env: { ...process.env, SERVER_DIR: dir } },
  );
  const stderr = collect(proc.stderr);

  const stop = async (): Promise<void> => {
    if (!servers.delete(stop)) return;
    try {
      await proc.stdin.end(); // the watchdog sends the server SIGTERM and waits for it
    } catch {
      // already closed
    }
    const exited = await Promise.race([proc.exited.then(() => true), Bun.sleep(5000)]);
    if (exited !== true) {
      proc.kill('SIGKILL');
      await proc.exited;
    }
    rmSync(dir, { recursive: true, force: true });
  };
  servers.add(stop);

  try {
    const line = await firstLine(proc.stdout, 15_000);
    const match = /^listening (http:\/\/\S+)$/.exec(line);
    if (!match?.[1]) throw new Error(`unexpected first line from server: ${line}`);
    const url = match[1].endsWith('/') ? match[1] : `${match[1]}/`;
    const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
    return {
      url,
      token,
      snapshot: async () => {
        const res = await fetch(new URL('api/v1/snapshot', url), { headers });
        if (!res.ok) throw new Error(`snapshot: HTTP ${res.status}`);
        return (await res.json()) as Snapshot;
      },
      push: async (request) => {
        const res = await fetch(new URL('api/v1/push', url), {
          method: 'POST',
          headers,
          body: JSON.stringify(request),
        });
        if (!res.ok) throw new Error(`push: HTTP ${res.status} ${await res.text()}`);
        return (await res.json()) as PushResponse;
      },
      stop,
    };
  } catch (error) {
    await stop();
    throw new Error(`${String(error)}\nserver stderr:\n${stderr.text()}`);
  }
}
