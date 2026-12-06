import { Database } from 'bun:sqlite';
import type { Subprocess } from 'bun';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Snapshot } from '../src/protocol.ts';

const serverDir = join(import.meta.dir, '..', '..', 'server');

export type SpikeServer = {
  url: string;
  token: string;
  snapshot(): Promise<Snapshot>;
  post(body: unknown): Promise<Response>;
  /** Rows in the server's change log, read straight from its SQLite file. */
  changeCount(): number;
  stop(): Promise<void>;
};

function goCommand(): string[] {
  if (process.env.GO) return [process.env.GO];
  try {
    if (Bun.spawnSync(['go', 'version']).exitCode === 0) return ['go'];
  } catch {
    // no go on PATH; fall through to mise
  }
  return ['mise', 'exec', 'go', '--', 'go'];
}

async function listenUrl(stdout: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stdout.getReader();
  const decoder = new TextDecoder();
  const { promise: timeout, reject } = Promise.withResolvers<never>();
  const timer = setTimeout(() => reject(new Error('server did not report its address')), 10_000);
  const line = (async () => {
    let text = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) throw new Error('server exited before listening');
      text += decoder.decode(value, { stream: true });
      const match = /listening on (http:\/\/\S+)\n/.exec(text);
      if (match?.[1]) return match[1];
    }
  })();
  try {
    return await Promise.race([line, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Builds the Go server into a fresh temp dir and starts it on an OS-allocated loopback port with a
 * throwaway database in the same dir. `stop()` kills only this process and removes the dir; the
 * server also exits by itself when this test process dies (its stdin closes).
 */
export async function startServer(): Promise<SpikeServer> {
  const dir = await mkdtemp(join(tmpdir(), 'localaction-spike-'));
  const bin = join(dir, 'localaction-spike');
  const dbPath = join(dir, 'spike.sqlite');
  const token = crypto.randomUUID();
  let proc: Subprocess<'pipe', 'pipe', 'inherit'> | undefined;

  const stop = async (): Promise<void> => {
    if (proc && proc.exitCode === null && proc.signalCode === null) {
      proc.kill('SIGTERM');
      const exited = await Promise.race([
        proc.exited.then(() => true),
        Bun.sleep(3000).then(() => false),
      ]);
      if (!exited) {
        proc.kill('SIGKILL');
        await proc.exited;
      }
    }
    await rm(dir, { recursive: true, force: true });
  };

  try {
    const build = Bun.spawn([...goCommand(), 'build', '-o', bin, '.'], {
      cwd: serverDir,
      stdout: 'ignore',
      stderr: 'pipe',
    });
    if ((await build.exited) !== 0) {
      throw new Error(`go build failed:\n${await new Response(build.stderr).text()}`);
    }
    proc = Bun.spawn([bin, '--db', dbPath, '--addr', '127.0.0.1:0', '--exit-on-stdin-eof'], {
      env: { ...process.env, SPIKE_TOKEN: token },
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'inherit',
    });
    const url = await listenUrl(proc.stdout);
    const authorization = `Bearer ${token}`;
    return {
      url,
      token,
      snapshot: async () => {
        const res = await fetch(`${url}/snapshot`, { headers: { authorization } });
        return (await res.json()) as Snapshot;
      },
      post: (body) =>
        fetch(`${url}/commands`, {
          method: 'POST',
          headers: { authorization, 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }),
      changeCount: () => {
        const db = new Database(dbPath, { readonly: true });
        try {
          const row = db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM changes').get();
          if (!row) throw new Error('COUNT(*) returned no row');
          return row.n;
        } finally {
          db.close();
        }
      },
      stop,
    };
  } catch (error) {
    await stop();
    throw error;
  }
}
