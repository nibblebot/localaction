import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { SyncClient, type SyncClientOptions } from '../src/client.ts';
import type { Command, Result } from '../src/protocol.ts';
import { startServer, type SpikeServer } from './server.ts';

setDefaultTimeout(20_000);

let server: SpikeServer;
const clients: SyncClient[] = [];

beforeAll(async () => {
  server = await startServer();
}, 300_000);

afterAll(async () => {
  for (const c of clients) c.setOnline(false);
  await server?.stop();
});

function client(options: Partial<SyncClientOptions> = {}): SyncClient {
  const c = new SyncClient({ baseUrl: server.url, token: server.token, ...options });
  clients.push(c);
  return c;
}

async function waitFor(what: string, check: () => boolean | Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(20);
  }
}

/** Every client has an empty outbox and has folded the server's whole log into its base. */
async function synced(...cs: SyncClient[]): Promise<void> {
  await waitFor('clients to sync', async () => {
    const { cursor } = await server.snapshot();
    return cs.every((c) => c.pending === 0 && c.cursor === cursor);
  });
}

async function expectMatchesServer(...cs: SyncClient[]): Promise<void> {
  const snapshot = await server.snapshot();
  for (const c of cs) {
    expect(c.cursor).toBe(snapshot.cursor);
    expect(c.rows('items')).toEqual(snapshot.tables.items ?? []);
    expect(c.rows('conflicts')).toEqual(snapshot.tables.conflicts ?? []);
  }
}

async function results(body: unknown): Promise<Result[]> {
  const res = await server.post(body);
  expect(res.status).toBe(200);
  return ((await res.json()) as { results: Result[] }).results;
}

/** A fetch that records every pushed batch and its results, optionally tampering afterwards. */
function recordingFetch(tamper?: (url: string, res: Response) => Promise<Response>) {
  const batches: number[][] = [];
  const responses: Result[][] = [];
  const recorded = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const res = await fetch(input, init);
    if (url.endsWith('/commands')) {
      const body = JSON.parse(String(init?.body)) as { commands: Command[] };
      batches.push(body.commands.map((c) => c.client_seq));
      responses.push(((await res.clone().json()) as { results: Result[] }).results);
    }
    return tamper ? tamper(url, res) : res;
  };
  return { fetch: recorded as typeof fetch, batches, responses };
}

test('two clients edit offline, reconnect, and converge on the server snapshot', async () => {
  const a = client();
  const b = client();
  a.setOnline(true);
  b.setOnline(true);
  const [shared, moved, doomed] = [Bun.randomUUIDv7(), Bun.randomUUIDv7(), Bun.randomUUIDv7()];
  a.put('items', shared, { title: 'shared', position: 'a0' });
  a.put('items', moved, { title: 'moved', position: 'a1' });
  a.put('items', doomed, { title: 'doomed', position: 'a2' });
  await synced(a, b);
  expect(b.get('items', shared)?.title).toBe('shared');

  a.setOnline(false);
  b.setOnline(false);
  const [onlyA, onlyB] = [Bun.randomUUIDv7(), Bun.randomUUIDv7()];
  a.patch('items', shared, { title: 'title from A', status: 'done' });
  a.put('items', onlyA, { title: 'created by A', parent_id: shared, position: 'a0' });
  a.patch('items', doomed, { title: 'edited by A' });
  b.patch('items', shared, { title: 'title from B' });
  b.move('items', moved, shared, 'a1');
  b.put('items', onlyB, { title: 'created by B', position: 'a3' });
  b.delete('items', doomed);

  // Offline, each client sees its own edits on top of the last server state, and nothing else.
  expect(a.get('items', shared)).toMatchObject({ title: 'title from A', status: 'done' });
  expect(b.get('items', shared)).toMatchObject({ title: 'title from B', status: 'open' });
  expect(a.get('items', onlyB)).toBeUndefined();
  expect(b.get('items', onlyA)).toBeUndefined();
  expect([a.pending, b.pending]).toEqual([3, 4]);

  b.setOnline(true);
  await synced(b);
  a.setOnline(true);
  await synced(a, b);

  const after = await server.snapshot();
  const row = (id: string) => after.tables.items?.find((r) => r.id === id);
  // Same field: later in server order (A reconnected last) wins. Disjoint fields both survive.
  expect(row(shared)).toMatchObject({ title: 'title from A', status: 'done', parent_id: null });
  expect(row(moved)?.parent_id).toBe(shared);
  expect(row(onlyA)?.parent_id).toBe(shared);
  expect(row(onlyB)?.title).toBe('created by B');
  // An edit to an item in Trash applies and the item stays in Trash.
  expect(row(doomed)?.title).toBe('edited by A');
  expect(row(doomed)?.deleted_at).toBeString();
  await expectMatchesServer(a, b);
});

test('a task created offline under a parent trashed elsewhere lands in Inbox with a conflict', async () => {
  const a = client();
  const b = client();
  a.setOnline(true);
  b.setOnline(true);
  const parent = Bun.randomUUIDv7();
  a.put('items', parent, { title: 'P' });
  await synced(a, b);

  b.setOnline(false);
  a.delete('items', parent);
  await synced(a);
  const task = Bun.randomUUIDv7();
  b.put('items', task, { title: 'T', parent_id: parent });
  expect(b.get('items', task)?.parent_id).toBe(parent); // B has not heard about the Trash yet

  b.setOnline(true);
  await synced(a, b);
  for (const c of [a, b]) {
    expect(c.get('items', parent)?.deleted_at).toBeString();
    expect(c.get('items', task)).toMatchObject({ title: 'T', parent_id: null });
    const conflicts = c.rows('conflicts').filter((r) => r.item_id === task);
    expect(conflicts).toMatchObject([{ rule: 'parent_in_trash', client_id: b.clientId }]);
    expect(JSON.parse(String(conflicts[0]?.original))).toEqual({ parent_id: parent });
  }
  await expectMatchesServer(a, b);
});

test('a malformed command is rejected locally; the rest of its batch and the next batch apply', async () => {
  const recorder = recordingFetch();
  const a = client({ fetch: recorder.fetch });
  a.setOnline(true);
  await synced(a);

  a.setOnline(false);
  const [first, second] = [Bun.randomUUIDv7(), Bun.randomUUIDv7()];
  const ok1 = a.put('items', first, { title: 'before the reject' });
  const bad = a.patch('items', first, { title: 42 });
  const ok2 = a.put('items', second, { title: 'after the reject' });
  expect(a.get('items', first)?.title).toBe(42); // optimistic apply does not validate
  const logged = server.changeCount();

  a.setOnline(true);
  await synced(a);
  expect(recorder.batches).toEqual([[ok1.client_seq, bad.client_seq, ok2.client_seq]]);
  expect(a.rejected).toEqual([{ command: bad, error: 'title must be a string' }]);
  expect(a.get('items', first)?.title).toBe('before the reject');
  expect(a.get('items', second)?.title).toBe('after the reject');
  expect(server.changeCount()).toBe(logged + 2); // rejects are not logged

  const bad2 = a.enqueue({ op: 'frobnicate', table: 'items', id: first });
  const ok3 = a.patch('items', second, { status: 'backlog' });
  await synced(a);
  expect(recorder.batches.at(-1)).toEqual([bad2.client_seq, ok3.client_seq]);
  expect(a.rejected.map((r) => r.error)).toEqual([
    'title must be a string',
    'unknown op "frobnicate"',
  ]);
  expect(a.get('items', second)?.status).toBe('backlog');
  await expectMatchesServer(a);

  a.discardRejected(bad.client_seq);
  expect(a.rejected.map((r) => r.command)).toEqual([bad2]);
});

test('the server hard-rejects every kind of malformed command without logging it', async () => {
  const id = Bun.randomUUIDv7();
  const malformed = [
    'not an object',
    { op: 'put', table: 'items', id, values: {} },
    { client_seq: 2, op: 'upsert', table: 'items', id },
    { client_seq: 3, op: 'put', table: 'people', id, values: {} },
    { client_seq: 4, op: 'put', table: 'conflicts', id, values: {} },
    { client_seq: 5, op: 'put', table: 'items', values: {} },
    { client_seq: 6, op: 'put', table: 'items', id, values: { title: ['x'] } },
    { client_seq: 7, op: 'put', table: 'items', id, values: { created_at: 'yesterday' } },
    { client_seq: 8, op: 'put', table: 'items', id, values: { colour: 'red' } },
  ];
  const valid = { client_seq: 9, op: 'put', table: 'items', id, values: { title: 'valid' } };
  const logged = server.changeCount();
  const got = await results({ client_id: crypto.randomUUID(), commands: [...malformed, valid] });
  expect(got.map((r) => r.status)).toEqual([
    ...malformed.map(() => 'rejected' as const),
    'applied',
  ]);
  expect(server.changeCount()).toBe(logged + 1);
  expect((await fetch(`${server.url}/snapshot`)).status).toBe(401);
});

test('re-sending an identical batch applies once and reports duplicates', async () => {
  const id = Bun.randomUUIDv7();
  const batch = {
    client_id: crypto.randomUUID(),
    commands: [
      { client_seq: 1, op: 'put', table: 'items', id, values: { title: 'once' } },
      { client_seq: 2, op: 'patch', table: 'items', id, values: { status: 'done' } },
    ],
  };
  const first = await results(batch);
  expect(first.map((r) => r.status)).toEqual(['applied', 'applied']);
  const logged = server.changeCount();
  const before = await server.snapshot();

  const again = await results(batch);
  expect(again).toEqual(first.map((r) => ({ ...r, status: 'duplicate' })));
  expect(server.changeCount()).toBe(logged);
  expect(await server.snapshot()).toEqual(before);

  // Reusing a client_seq for a different command is an error, not a duplicate.
  const reused = { ...batch.commands[0], values: { title: 'twice' } };
  expect(await results({ ...batch, commands: [reused] })).toEqual([
    { client_seq: 1, status: 'rejected', error: 'client_seq already used by a different command' },
  ]);
});

test('a push whose response is lost is resent, acknowledged as a duplicate, and kept until the feed has it', async () => {
  let feedBlocked = false;
  let dropNextPush = false;
  const recorder = recordingFetch(async (url, res) => {
    if (url.endsWith('/commands') && dropNextPush) {
      dropNextPush = false;
      throw new TypeError('connection reset after the server applied the batch');
    }
    if (url.includes('/changes?') && feedBlocked) {
      await res.body?.cancel();
      throw new TypeError('feed unreachable');
    }
    return res;
  });
  const a = client({ fetch: recorder.fetch });
  a.setOnline(true);
  await synced(a);

  a.setOnline(false);
  feedBlocked = true;
  dropNextPush = true;
  a.setOnline(true);
  const id = Bun.randomUUIDv7();
  const cmd = a.put('items', id, { title: 'sent twice' });
  const logged = server.changeCount();
  await waitFor('the resend to be answered', () => recorder.responses.length === 2);
  // Real wait: proving that no third push happens needs a window against the live server.
  await Bun.sleep(200);

  const seq = recorder.responses[0]?.[0]?.seq;
  expect(recorder.responses).toEqual([
    [{ client_seq: cmd.client_seq, status: 'applied', seq }],
    [{ client_seq: cmd.client_seq, status: 'duplicate', seq }],
  ]);
  expect(server.changeCount()).toBe(logged + 1);
  expect(recorder.batches).toHaveLength(2); // acknowledged commands are not resent
  expect(a.pending).toBe(1);
  expect(a.get('items', id)?.title).toBe('sent twice');

  feedBlocked = false;
  await synced(a);
  await expectMatchesServer(a);
});

for (const late of ['push response', 'feed event'] as const) {
  test(`the view does not flicker when the ${late} arrives last`, async () => {
    // Real delays: the race is between two genuine responses from the live server.
    const recorder = recordingFetch(async (url, res) => {
      if (late === 'push response' && url.endsWith('/commands')) {
        await Bun.sleep(150);
      } else if (late === 'feed event' && url.includes('/changes?') && res.body) {
        const slow = new TransformStream<Uint8Array, Uint8Array>({
          async transform(chunk, controller) {
            await Bun.sleep(150);
            controller.enqueue(chunk);
          },
        });
        return new Response(res.body.pipeThrough(slow), {
          status: res.status,
          headers: res.headers,
        });
      }
      return res;
    });
    const a = client({ fetch: recorder.fetch });
    a.setOnline(true);
    const id = Bun.randomUUIDv7();
    a.put('items', id, { title: 'v1' });
    await synced(a);

    const seen: unknown[] = [];
    const unsubscribe = a.onChange(() => seen.push(a.get('items', id)?.title));
    a.patch('items', id, { title: 'v2' });
    await synced(a);
    unsubscribe();
    expect(seen.length).toBeGreaterThan(1);
    expect(new Set(seen)).toEqual(new Set(['v2']));
    await expectMatchesServer(a);
  });
}
