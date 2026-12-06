// Engine behaviour against the in-process fake server: reactivity, the ack rule over the wire,
// ambiguous push outcomes, liveness, auth, resets, batching, and the schema handshake.
import { afterEach, describe, expect, test } from 'bun:test';
import { IDBFactory } from 'fake-indexeddb';
import { createEffect, createRoot, flush } from 'solid-js';
import { SCHEMA_VERSION, type Command } from '../../src/contract.ts';
import type { FetchFn } from '../../src/sync/index.ts';
import { FakeServer } from '../support/fake-server.ts';
import { ManualClock, closeEngines, makeEngine, storeContents, waitFor } from '../support/sync.ts';

afterEach(closeEngines);

const URL_ = 'http://fake.test/';

const putTask = (id: string, title = id): Command => ({
  op: 'put',
  table: 'items',
  id,
  values: { kind: 'task', title },
});

function connect(server: FakeServer, options: Parameters<typeof makeEngine>[0] = {}) {
  return makeEngine({
    server: { url: URL_, token: server.token },
    fetch: server.fetch,
    ...options,
  });
}

describe('visible state', () => {
  test('the store is reactive: optimistic writes show at once and survive the server ack', async () => {
    const server = new FakeServer();
    const engine = connect(server);
    await engine.ready;
    await waitFor('live', () => engine.status.phase === 'live');

    const titles: (string | undefined)[] = [];
    const dispose = createRoot((dispose) => {
      createEffect(
        () => engine.tables.items.x?.title,
        (title) => void titles.push(title),
      );
      return dispose;
    });
    flush();
    void engine.enqueue(putTask('x', 'One'));
    flush();
    expect(titles).toEqual([undefined, 'One']);
    expect(engine.status.pendingIds).toEqual({ x: true });
    expect(engine.status.pendingCount).toBe(1);

    await waitFor('acknowledged', () => engine.status.pendingCount === 0);
    flush();
    expect(engine.status.pendingIds).toEqual({});
    expect(engine.current().items.x).toEqual(server.tables.items.x!);
    expect(storeContents(engine)).toEqual(engine.current());
    // The server row replaced the optimistic copy; the title column never changed.
    expect(titles).toEqual([undefined, 'One']);

    void engine.enqueue({ op: 'patch', table: 'items', id: 'x', values: { title: 'Two' } });
    flush();
    expect(titles).toEqual([undefined, 'One', 'Two']);
    dispose();
  });
});

describe('push', () => {
  test('ambiguous outcomes resend the whole batch with the original client_seqs', async () => {
    const server = new FakeServer();
    server.live = false; // the feed stays silent, so only push results can be observed
    server.applyBeforeFault = true;
    server.pushFaults.push(500, 'network');
    const engine = connect(server, { online: false });
    await engine.ready;
    await Promise.all([engine.enqueue(putTask('a')), engine.enqueue(putTask('b'))]);
    engine.setOnline(true);

    await waitFor('three pushes', () => server.pushes.length === 3);
    for (const push of server.pushes) {
      expect(push.commands.map((c) => c.client_seq)).toEqual([1, 2]);
    }
    expect(server.log).toHaveLength(2);
    // A later command goes out alone: the third response was settled and acknowledged 1 and 2,
    // which stay pending and visible because the base does not contain their changes yet.
    await engine.enqueue(putTask('c'));
    await waitFor('fourth push', () => server.pushes.length === 4);
    expect(server.pushes[3]?.commands.map((c) => c.client_seq)).toEqual([3]);
    expect(engine.status.pendingCount).toBe(3);
    expect(engine.current().items.a?.title).toBe('a');

    server.live = true;
    server.dropFeeds(); // reconnect from the cursor delivers the backlog
    await waitFor('acknowledged', () => engine.status.pendingCount === 0);
    expect(server.pushes).toHaveLength(4);
    expect(engine.current()).toEqual(server.tables);
  });

  test('at most 100 commands per batch', async () => {
    const server = new FakeServer();
    const engine = connect(server, { online: false });
    await engine.ready;
    await Promise.all(Array.from({ length: 150 }, (_, i) => engine.enqueue(putTask(`t${i}`))));
    engine.setOnline(true);
    await waitFor('acknowledged', () => engine.status.pendingCount === 0);
    expect(server.pushes.map((p) => p.commands.length)).toEqual([100, 50]);
    expect(Object.keys(engine.current().items)).toHaveLength(150);
  });

  test('a refused request splits the batch; a single refused command is rejected', async () => {
    const server = new FakeServer();
    server.pushFaults.push(413, 413, 413);
    const engine = connect(server, { online: false });
    await engine.ready;
    for (const id of ['a', 'b', 'c', 'd']) await engine.enqueue(putTask(id));
    engine.setOnline(true);
    await waitFor('settled', () => engine.status.pendingCount === 0);
    expect(server.pushes.map((p) => p.commands.map((c) => c.client_seq))).toEqual([
      [1, 2, 3, 4],
      [1, 2],
      [1],
      [2, 3, 4],
    ]);
    expect(engine.status.rejected.map((r) => [r.client_seq, r.error.code])).toEqual([
      [1, 'internal'],
    ]);
    expect(Object.keys(engine.current().items).sort()).toEqual(['b', 'c', 'd']);
  });
});

describe('connection', () => {
  test('a silent feed is aborted after 45 s and reconnected from the cursor', async () => {
    const server = new FakeServer();
    const clock = new ManualClock();
    const engine = connect(server, { clock });
    await engine.ready;
    await waitFor('live', () => engine.status.phase === 'live');
    const feeds = (): string[] => server.requests.filter((r) => r.startsWith('changes'));
    expect(feeds()).toEqual(['changes?after=0']);

    clock.advance(44_999);
    expect(server.openFeeds).toBe(1); // an abort would close it synchronously

    clock.advance(1);
    await waitFor('dropped', () => engine.status.phase === 'connecting');
    expect(server.openFeeds).toBe(0);
    clock.advance(20); // first backoff step
    await waitFor('reconnected', () => engine.status.phase === 'live');
    expect(feeds()).toEqual(['changes?after=0', 'changes?after=0']);
  });

  test('401 stops sync and keeps store and outbox; setToken resumes', async () => {
    const server = new FakeServer();
    const engine = makeEngine({ server: { url: URL_, token: 'wrong' }, fetch: server.fetch });
    await engine.ready;
    await waitFor('unauthorized', () => engine.status.phase === 'unauthorized');
    // A push would be sent synchronously from enqueue's settlement; none is.
    await engine.enqueue(putTask('x'));
    expect(server.requests).toEqual(['snapshot']);
    expect(engine.current().items.x?.title).toBe('x');
    expect(engine.status.pendingCount).toBe(1);

    engine.setToken(server.token);
    await waitFor('acknowledged', () => engine.status.pendingCount === 0);
    expect(engine.status.phase).toBe('live');
    expect(server.tables.items.x?.title).toBe('x');
  });

  test('reset takes a new snapshot', async () => {
    const server = new FakeServer();
    const engine = connect(server);
    await engine.ready;
    await waitFor('live', () => engine.status.phase === 'live');
    server.apply({
      client_id: 'other',
      schema_version: 1,
      commands: [{ ...putTask('o'), client_seq: 1 }],
    });
    await waitFor('feed', () => engine.status.cursor === 1);
    server.reset('cursor_expired');
    await waitFor(
      're-snapshot',
      () => server.requests.filter((r) => r === 'snapshot').length === 2,
    );
    await waitFor('live', () => engine.status.phase === 'live');
    expect(engine.current()).toEqual(server.tables);
  });

  test('a replaced server (new server_id) re-bootstraps and receives the outbox', async () => {
    const first = new FakeServer();
    const second = new FakeServer();
    second.serverId = 'replacement';
    let target = first;
    const fetch: FetchFn = (url, init) => target.fetch(url, init);
    const engine = makeEngine({ server: { url: URL_, token: first.token }, fetch });
    await engine.ready;
    await waitFor('live', () => engine.status.phase === 'live');
    first.apply({
      client_id: 'other',
      schema_version: 1,
      commands: [{ ...putTask('old'), client_seq: 1 }],
    });
    await waitFor('feed', () => engine.status.cursor === 1);

    engine.setOnline(false);
    await engine.enqueue(putTask('mine'));
    target = second;
    engine.setOnline(true);
    await waitFor('acknowledged', () => engine.status.pendingCount === 0);
    expect(engine.status.serverId).toBe('replacement');
    expect(Object.keys(engine.current().items)).toEqual(['mine']);
    expect(engine.current()).toEqual(second.tables);
  });

  test('online/offline window events drive the network switch; persist() is reported', async () => {
    const server = new FakeServer();
    const win = new EventTarget();
    const engine = connect(server, { window: win, storage: { persist: async () => true } });
    await engine.ready;
    await waitFor('live', () => engine.status.phase === 'live');
    expect(engine.status.persisted).toBe(true);
    win.dispatchEvent(new Event('offline'));
    await waitFor('offline', () => engine.status.phase === 'offline');
    expect(server.openFeeds).toBe(0);
    win.dispatchEvent(new Event('online'));
    await waitFor('live again', () => engine.status.phase === 'live');
  });
});

describe('schema handshake (§8)', () => {
  test('server newer: flush the outbox, discard the cache, reload hook, re-snapshot', async () => {
    const server = new FakeServer();
    const indexedDB = new IDBFactory();
    const dbName = 'schema-newer';
    const events: string[] = [];
    const engine = connect(server, {
      indexedDB,
      dbName,
      onReloadRequired: (version) => {
        events.push(`reload ${version} after ${server.log.length} changes`);
      },
    });
    await engine.ready;
    await waitFor('live', () => engine.status.phase === 'live');
    engine.setOnline(false);
    await engine.enqueue(putTask('flushed'));
    server.schemaVersion = SCHEMA_VERSION + 1;
    engine.setOnline(true);
    await waitFor(
      'upgraded',
      () => engine.status.phase === 'live' && engine.status.pendingCount === 0,
    );
    expect(events).toEqual([`reload ${SCHEMA_VERSION + 1} after 1 changes`]);
    expect(server.pushes[0]?.schema_version).toBe(SCHEMA_VERSION);
    expect(server.requests.filter((r) => r === 'snapshot')).toHaveLength(2);
    expect(engine.current()).toEqual(server.tables);
  });

  test('server older: stop syncing and keep the outbox', async () => {
    const server = new FakeServer();
    server.schemaVersion = SCHEMA_VERSION - 1;
    const engine = connect(server, { online: false });
    await engine.ready;
    await engine.enqueue(putTask('kept'));
    engine.setOnline(true);
    await waitFor('outdated', () => engine.status.phase === 'server_outdated');
    expect(server.requests).toEqual(['snapshot']);
    expect(engine.status.pendingCount).toBe(1);
    expect(engine.current().items.kept?.title).toBe('kept');
  });
});
