// Harness for the real Go server: builds `cmd/localaction` once per test process (with `-tags
// noassets`, so no web build is needed), then starts `localaction serve` on an OS-allocated port
// with a throwaway database under the OS temp dir. Every process started here is killed by
// `stop()`, and by an exit hook if a test run dies before that.
import type { Subprocess } from 'bun';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { PushRequest, PushResponse, Snapshot } from '../../src/contract.ts';

const repoRoot = resolve(import.meta.dir, '../../..');
const running = new Set<Subprocess>();
const tempDirs = new Set<string>();

process.once('exit', () => {
  for (const proc of running) proc.kill('SIGKILL');
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.add(dir);
  return dir;
}

let binary: Promise<string> | undefined;

/** Builds the server binary into a temp dir, once per test process. */
export function serverBinary(): Promise<string> {
  binary ??= (async () => {
    const bin = join(tempDir('localaction-web-test-bin-'), 'localaction');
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
  const dir = tempDir('localaction-web-test-');
  const token = crypto.randomUUID();
  const proc = Bun.spawn(
    [bin, 'serve', '--addr', '127.0.0.1:0', '--db', join(dir, 'db.sqlite'), '--token', token],
    { stdout: 'pipe', stderr: 'pipe' },
  );
  running.add(proc);
  const stderr = collect(proc.stderr);

  const stop = async (): Promise<void> => {
    if (running.delete(proc)) {
      proc.kill('SIGTERM');
      const exited = await Promise.race([proc.exited.then(() => true), Bun.sleep(3000)]);
      if (exited !== true) {
        proc.kill('SIGKILL');
        await proc.exited;
      }
    }
    rmSync(dir, { recursive: true, force: true });
    tempDirs.delete(dir);
  };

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
