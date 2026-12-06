// Starts the real `localaction serve` (built with assets by global-setup.ts) for one test: an
// OS-allocated port, a throwaway database and a random token in a fresh directory under the OS temp
// dir. The base URL comes from the first stdout line, `listening <base URL>`.
//
// Cleanup: `stop()` ends the server and removes its directory. Every server also runs behind a
// shell watchdog that stops it when this process's end of the watchdog's stdin closes, so a worker
// that crashes or is killed leaves no server behind.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { PushRequest, PushResponse, Snapshot } from '../src/contract.ts';

/** Set by global-setup.ts: the binary built with the web assets embedded. */
export const BINARY_ENV = 'LOCALACTION_E2E_BINARY';

/**
 * Runs `$@` in the background; at EOF on stdin stops it, then removes `$SERVER_DIR`. The shell lets
 * go of stdout and stderr so the pipes close as soon as the server exits, and ignores the signals a
 * terminal or a group kill sends (Ctrl-C would otherwise kill it and orphan the server, which as a
 * background job ignores SIGINT): it lives until this process is gone, then cleans up.
 */
const WATCHDOG =
  '"$@" </dev/null & child=$!; trap "" INT TERM HUP; exec >/dev/null 2>&1; read -r _; ' +
  'kill -TERM "$child"; wait "$child"; rm -rf "$SERVER_DIR"';

/** Longer than the server's own shutdown grace (10 s), so a clean stop is never cut short. */
const STOP_TIMEOUT_MS = 15_000;
const START_TIMEOUT_MS = 15_000;

export interface E2EServer {
  /** Base URL, e.g. `http://127.0.0.1:43211/`. */
  url: string;
  token: string;
  /** `GET /api/v1/snapshot`. */
  snapshot(): Promise<Snapshot>;
  /** `POST /api/v1/push`, for setting up server state outside the app. */
  push(request: PushRequest): Promise<PushResponse>;
  /** The server's stderr so far (its log). */
  log(): string;
  stop(): Promise<void>;
}

export async function startServer(): Promise<E2EServer> {
  const bin = process.env[BINARY_ENV];
  if (!bin) throw new Error(`${BINARY_ENV} is not set; run the suite through playwright.config.ts`);
  const dir = mkdtempSync(join(tmpdir(), 'localaction-e2e-'));
  const token = randomUUID();
  const serve = [bin, 'serve', '--addr', '127.0.0.1:0', '--db', join(dir, 'db.sqlite')];
  const proc = spawn('sh', ['-c', WATCHDOG, 'sh', ...serve, '--token', token], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, SERVER_DIR: dir },
  });
  const exit = Promise.withResolvers<true>();
  const first = Promise.withResolvers<string>();
  proc.once('exit', () => exit.resolve(true));
  // Closing stdin after the watchdog died raises EPIPE; there is nothing left to stop then.
  proc.stdin.on('error', () => {});
  proc.once('error', (error) => {
    first.reject(error);
    exit.resolve(true);
  });
  let stderr = '';
  proc.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));

  let stopped = false;
  const stop = async (): Promise<void> => {
    if (stopped) return;
    stopped = true;
    proc.stdin.end(); // the watchdog sends the server SIGTERM and waits for it
    if (!(await Promise.race([exit.promise, sleep(STOP_TIMEOUT_MS, false, { ref: false })]))) {
      proc.kill('SIGKILL');
      await exit.promise;
    }
    rmSync(dir, { recursive: true, force: true });
  };

  try {
    let stdout = '';
    const timer = setTimeout(
      () => first.reject(new Error('server did not report listening in time')),
      START_TIMEOUT_MS,
    );
    proc.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      stdout += chunk;
      const end = stdout.indexOf('\n');
      if (end >= 0) first.resolve(stdout.slice(0, end));
    });
    proc.stdout.once('end', () =>
      first.reject(new Error(`server exited early; stdout: ${stdout}`)),
    );
    const line = await first.promise.finally(() => clearTimeout(timer));
    const match = /^listening (http:\/\/\S+\/)$/.exec(line);
    if (!match?.[1]) throw new Error(`unexpected first line from server: ${line}`);
    const url = match[1];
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
      log: () => stderr,
      stop,
    };
  } catch (error) {
    await stop();
    throw new Error(`${String(error)}\nserver stderr:\n${stderr}`, { cause: error });
  }
}
