// The engine against the real Go server (built once per run, one throwaway server per test).
import { afterEach, beforeAll, beforeEach, expect, test } from 'bun:test';
import { IDBFactory } from 'fake-indexeddb';
import { SCHEMA_VERSION, type Command, type Snapshot } from '../../src/contract.ts';
import type { FetchFn, SyncEngine } from '../../src/sync/index.ts';
import { SyncStore } from '../../src/sync/idb.ts';
import { serverBinary, startServer, type TestServer } from '../support/server.ts';
import { closeEngines, makeEngine, storeContents, tablesOf, waitFor } from '../support/sync.ts';

let server: TestServer;

beforeAll(() => serverBinary(), 180_000);
beforeEach(async () => {
  server = await startServer();
});
afterEach(async () => {
  await closeEngines();
  await server?.stop(); // unset when the first start failed
});

const putTask = (id: string, values: Record<string, unknown> = {}): Command => ({
  op: 'put',
  table: 'items',
  id,
  values: { kind: 'task', title: id, ...values },
});

function engine(options: Parameters<typeof makeEngine>[0] = {}): SyncEngine {
  return makeEngine({ server, ...options });
}

const live = (e: SyncEngine) => waitFor('live', () => e.status.phase === 'live');

/** Waits until every engine is caught up with an empty outbox, then checks they equal the server. */
async function converged(...engines: SyncEngine[]): Promise<void> {
  for (const e of engines) await waitFor('outbox empty', () => e.status.pendingCount === 0);
  const snapshot = await server.snapshot();
  for (const e of engines) {
    await waitFor('caught up', () => e.status.cursor === snapshot.cursor);
    expect(e.current()).toEqual(tablesOf(snapshot));
    expect(storeContents(e)).toEqual(e.current());
  }
}

/**
 * A fetch that shows the test server as one schema version ahead once `ahead` is set: snapshot, push responses,
 * and the feed's hello report the next version, while requests reach the server unchanged. A real
 * older client cannot stand in, because a batch must declare a version the server has.
 */
function serverAhead(): { fetch: FetchFn; ahead: boolean } {
  const state = {
    ahead: false,
    fetch: async (url: string, init: RequestInit): Promise<Response> => {
      const res = await fetch(url, init);
      if (!state.ahead || !res.ok || !res.body) return res;
      if (new URL(url).pathname.endsWith('/changes')) {
        return new Response(res.body.pipeThrough(bumpHello()), res);
      }
      const body = (await res.json()) as { schema_version: number };
      return Response.json({ ...body, schema_version: body.schema_version + 1 }, res);
    },
  };
  return state;
}

/** Rewrites the feed's `hello` frame to report the next schema version. */
function bumpHello(): TransformStream<Uint8Array, Uint8Array> {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffer = '';
  return new TransformStream({
    transform(chunk, controller) {
      buffer += decoder.decode(chunk, { stream: true });
      for (let end = buffer.indexOf('\n\n'); end !== -1; end = buffer.indexOf('\n\n')) {
        let frame = buffer.slice(0, end + 2);
        buffer = buffer.slice(end + 2);
        if (frame.startsWith('event: hello\n')) {
          frame = frame.replace(
            /"schema_version":(\d+)/,
            (_, v: string) => `"schema_version":${Number(v) + 1}`,
          );
        }
        controller.enqueue(encoder.encode(frame));
      }
    },
  });
}

async function storedOutbox(indexedDB: IDBFactory, dbName: string): Promise<number[]> {
  const store = await SyncStore.open(indexedDB, dbName);
  try {
    return (await store.loadQueues()).outbox.map((e) => e.client_seq);
  } finally {
    store.close();
  }
}

test('offline edits survive a reload and are acknowledged after reconnecting', async () => {
  const indexedDB = new IDBFactory();
  const dbName = 'reload';
  const first = engine({ indexedDB, dbName });
  await live(first);
  await first.enqueue({ op: 'put', table: 'areas', id: 'home', values: { name: 'Home' } });
  await first.enqueue(putTask('paint', { area_id: 'home' }));
  await converged(first);

  first.setOnline(false);
  await first.enqueue({
    op: 'patch',
    table: 'items',
    id: 'paint',
    values: { title: 'Paint door' },
  });
  await first.enqueue(putTask('sand', { parent_id: 'paint' }));
  const clientId = first.status.clientId;
  await first.close();

  // The reload: a new engine on the same IndexedDB, still without network.
  const second = engine({ indexedDB, dbName, online: false });
  await second.ready;
  expect(second.status.clientId).toBe(clientId);
  expect(second.status.pendingCount).toBe(2);
  expect(second.current().items.paint?.title).toBe('Paint door');
  expect(second.current().items.sand).toMatchObject({ parent_id: 'paint', title: 'sand' });
  expect(second.current().areas.home?.name).toBe('Home');
  expect(storeContents(second)).toEqual(second.current());

  second.setOnline(true);
  await converged(second);
  expect(second.current().items.paint?.title).toBe('Paint door');
  expect(second.current().items.sand?.parent_id).toBe('paint');
  expect(await storedOutbox(indexedDB, dbName)).toEqual([]);
});

test('two clients converge after overlapping and disjoint offline edits', async () => {
  const a = engine();
  const b = engine();
  await Promise.all([live(a), live(b)]);
  await a.enqueue(putTask('shared'));
  await a.enqueue(putTask('doomed'));
  await converged(a, b);

  a.setOnline(false);
  b.setOnline(false);
  // Overlapping: both rename the same item. Disjoint: different columns of it, separate creates.
  await a.enqueue({ op: 'patch', table: 'items', id: 'shared', values: { title: 'from A' } });
  await a.enqueue({ op: 'patch', table: 'items', id: 'shared', values: { body: 'note from A' } });
  await a.enqueue(putTask('a-only'));
  await a.enqueue({ op: 'delete', table: 'items', id: 'doomed' });
  await b.enqueue({ op: 'patch', table: 'items', id: 'shared', values: { title: 'from B' } });
  await b.enqueue({ op: 'patch', table: 'items', id: 'shared', values: { date: '2026-12-24' } });
  await b.enqueue(putTask('b-only'));
  await b.enqueue({ op: 'patch', table: 'items', id: 'doomed', values: { title: 'edited' } });
  expect(a.current().items['b-only']).toBeUndefined();
  expect(b.current().items.shared?.title).toBe('from B');

  a.setOnline(true);
  await converged(a);
  b.setOnline(true);
  await converged(a, b);
  expect(a.current()).toEqual(b.current());
  const shared = b.current().items.shared;
  expect(shared).toMatchObject({ title: 'from B', body: 'note from A', date: '2026-12-24' });
  expect(b.current().items.doomed).toMatchObject({ title: 'edited' });
  expect(b.current().items.doomed?.deleted_at).not.toBeNull();
  expect(Object.keys(b.current().items).sort()).toEqual(['a-only', 'b-only', 'doomed', 'shared']);
});

test('a create under a parent trashed meanwhile lands in Inbox with a conflict row on both', async () => {
  const a = engine();
  const b = engine();
  await Promise.all([live(a), live(b)]);
  await a.enqueue({
    op: 'put',
    table: 'items',
    id: 'project',
    values: { kind: 'project', title: 'Garden' },
  });
  await converged(a, b);

  b.setOnline(false);
  await a.enqueue({ op: 'delete', table: 'items', id: 'project' });
  await converged(a);
  await b.enqueue(putTask('weed', { parent_id: 'project' }));
  expect(b.current().items.weed?.parent_id).toBe('project'); // b has not seen the delete

  b.setOnline(true);
  await converged(a, b);
  for (const e of [a, b]) {
    expect(e.current().items.weed).toMatchObject({ parent_id: null, area_id: null });
    const conflicts = Object.values(e.current().conflicts);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toMatchObject({
      rule: 'placement_trashed',
      row_table: 'items',
      row_id: 'weed',
      op: 'put',
      client_id: b.status.clientId,
      detail: { parent_id: 'project' },
      deleted_at: null,
    });
  }
});

test('a hard reject goes to the rejected list; later commands still apply; retry and discard', async () => {
  const e = engine({ online: false });
  await e.ready;
  await e.enqueue(putTask('ok'));
  const bad = await e.enqueue({
    op: 'put',
    table: 'items',
    id: 'bad',
    values: { kind: 'task', title: 42 },
  } as unknown as Command);
  await e.enqueue({ op: 'patch', table: 'items', id: 'ok', values: { title: 'still applied' } });
  expect(e.current().items.bad).toBeUndefined(); // never shown: the server would reject it

  e.setOnline(true);
  await converged(e);
  expect(e.status.rejected).toHaveLength(1);
  expect(e.status.rejected[0]).toMatchObject({ client_seq: bad, error: { code: 'bad_value' } });
  expect(e.current().items.ok?.title).toBe('still applied');

  const retried = await e.retry(bad);
  expect(retried).toBeGreaterThan(bad);
  await waitFor('rejected again', () => e.status.rejected[0]?.client_seq === retried);
  expect(e.status.rejected).toHaveLength(1);
  expect(e.status.pendingCount).toBe(0);

  await e.discard(retried!);
  expect(e.status.rejected).toEqual([]);
  await converged(e);
});

test('schema bump, server newer: outbox flushed, cache discarded, reload hook, re-snapshot', async () => {
  const indexedDB = new IDBFactory();
  const dbName = 'older-build';
  const upgraded = serverAhead();
  const reloads: number[] = [];
  let snapshotAtReload: Promise<Snapshot> | undefined;
  const e = engine({
    indexedDB,
    dbName,
    fetch: upgraded.fetch,
    onReloadRequired: (version) => {
      reloads.push(version);
      snapshotAtReload = server.snapshot();
    },
  });
  await live(e);
  e.setOnline(false);
  await e.enqueue(putTask('queued-before-upgrade'));
  upgraded.ahead = true;
  e.setOnline(true);
  await converged(e);
  expect(e.status.phase).toBe('live');
  expect(reloads).toEqual([SCHEMA_VERSION + 1]);
  // The outbox reached the server before the reload hook ran.
  expect((await snapshotAtReload)?.tables.items.map((i) => i.id)).toEqual([
    'queued-before-upgrade',
  ]);
  // The cache was rebuilt from the newer server's snapshot.
  const store = await SyncStore.open(indexedDB, dbName);
  expect((await store.loadCache())?.meta.schema_version).toBe(SCHEMA_VERSION + 1);
  store.close();
});

test('schema bump, server older: sync stops as server_outdated and the outbox is kept', async () => {
  const indexedDB = new IDBFactory();
  const dbName = 'newer-build';
  const e = engine({ indexedDB, dbName, online: false, schemaVersion: SCHEMA_VERSION + 1 });
  await e.ready;
  const seq = await e.enqueue(putTask('waits'));
  e.setOnline(true);
  await waitFor('outdated', () => e.status.phase === 'server_outdated');
  expect(e.status.pendingCount).toBe(1);
  expect(e.current().items.waits?.title).toBe('waits');
  expect((await server.snapshot()).tables.items).toEqual([]);
  expect(await storedOutbox(indexedDB, dbName)).toEqual([seq]);
});

test('two tabs share one client_id and outbox, write at once without seq collisions', async () => {
  const indexedDB = new IDBFactory();
  const dbName = 'tabs';
  const one = engine({ indexedDB, dbName });
  const two = engine({ indexedDB, dbName });
  await Promise.all([live(one), live(two)]);
  expect(one.status.clientId).toBe(two.status.clientId);

  const seqs = await Promise.all(
    Array.from({ length: 30 }, (_, i) => (i % 2 ? one : two).enqueue(putTask(`t${i}`))),
  );
  expect(new Set(seqs).size).toBe(30);
  await converged(one, two);
  expect(Object.keys(one.current().items)).toHaveLength(30);
  expect(await storedOutbox(indexedDB, dbName)).toEqual([]);

  // Offline in both tabs: each sees the other's queued commands through the shared outbox.
  one.setOnline(false);
  two.setOnline(false);
  await one.enqueue({ op: 'patch', table: 'items', id: 't0', values: { title: 'from tab one' } });
  await waitFor('tab two sees it', () => two.current().items.t0?.title === 'from tab one');
  expect(two.status.pendingCount).toBe(1);
  two.setOnline(true);
  await converged(two);
  one.setOnline(true);
  await converged(one, two);
  expect(one.current().items.t0?.title).toBe('from tab one');
});
