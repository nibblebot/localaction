// IndexedDB persistence for the sync engine. One database per browser profile, shared by tabs:
//   meta     — client_id, next_seq (identity), and the cache's server_id, schema_version, cursor
//   rows     — cached base rows, keyed [table, id]
//   outbox   — pending commands, keyed by client_seq
//   rejected — hard-rejected commands, keyed by client_seq
// Every transaction is created synchronously by its method, so a tab's writes and reads apply in
// call order.
import { TABLES, type Command, type RowChange, type TableName } from '../contract.ts';
import { emptyTables, type Tables } from '../model/tree.ts';
import type { OutboxEntry, RejectedEntry } from './outbox.ts';

const VERSION = 1;

/** Which server and schema the cached base rows came from, and how far they reach. */
export interface CacheMeta {
  server_id: string;
  schema_version: number;
  cursor: number;
}

interface StoredRow {
  table: TableName;
  id: string;
  row: unknown;
}

function req<T>(request: IDBRequest<T>): Promise<T> {
  const { promise, resolve, reject } = Promise.withResolvers<T>();
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
  return promise;
}

function done(tx: IDBTransaction): Promise<void> {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  tx.oncomplete = () => resolve();
  tx.onerror = () => reject(tx.error);
  tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  return promise;
}

function replaceRows(rows: IDBObjectStore, tables: Tables): void {
  rows.clear();
  for (const table of TABLES) {
    for (const row of Object.values(tables[table])) rows.put({ table, id: row.id, row });
  }
}

export class SyncStore {
  private readonly db: IDBDatabase;

  private constructor(db: IDBDatabase) {
    this.db = db;
    // A newer schema in another tab: step aside so its upgrade is not blocked.
    db.onversionchange = () => db.close();
  }

  static async open(factory: IDBFactory, name: string): Promise<SyncStore> {
    const request = factory.open(name, VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore('meta');
      db.createObjectStore('rows', { keyPath: ['table', 'id'] });
      db.createObjectStore('outbox', { keyPath: 'client_seq' });
      db.createObjectStore('rejected', { keyPath: 'client_seq' });
    };
    return new SyncStore(await req(request));
  }

  close(): void {
    this.db.close();
  }

  /** This profile's client_id, created with a fresh counter when storage has none (§5 Identity). */
  async clientId(fresh: () => string): Promise<string> {
    const tx = this.db.transaction('meta', 'readwrite');
    const meta = tx.objectStore('meta');
    let id = (await req(meta.get('client_id'))) as string | undefined;
    if (id === undefined) {
      id = fresh();
      meta.put(id, 'client_id');
      meta.put(1, 'next_seq');
    }
    await done(tx);
    return id;
  }

  /** The cached base, or null when there is none. */
  async loadCache(): Promise<{ meta: CacheMeta; tables: Tables } | null> {
    const tx = this.db.transaction(['meta', 'rows'], 'readonly');
    const meta = tx.objectStore('meta');
    const [server_id, schema_version, cursor, rows] = await Promise.all([
      req(meta.get('server_id')),
      req(meta.get('schema_version')),
      req(meta.get('cursor')),
      req(tx.objectStore('rows').getAll()),
    ]);
    if (
      typeof server_id !== 'string' ||
      typeof schema_version !== 'number' ||
      typeof cursor !== 'number'
    ) {
      return null;
    }
    const tables = emptyTables() as unknown as Record<TableName, Record<string, unknown>>;
    for (const { table, id, row } of rows as StoredRow[]) {
      if (TABLES.includes(table)) tables[table][id] = row;
    }
    return { meta: { server_id, schema_version, cursor }, tables: tables as unknown as Tables };
  }

  async loadQueues(): Promise<{ outbox: OutboxEntry[]; rejected: RejectedEntry[] }> {
    const tx = this.db.transaction(['outbox', 'rejected'], 'readonly');
    const [outbox, rejected] = await Promise.all([
      req(tx.objectStore('outbox').getAll()),
      req(tx.objectStore('rejected').getAll()),
    ]);
    return { outbox: outbox as OutboxEntry[], rejected: rejected as RejectedEntry[] };
  }

  /**
   * Appends commands to the outbox, allocating each `client_seq` from `next_seq` in the same
   * transaction, so concurrent tabs never hand out one seq twice (§5 Identity).
   */
  async enqueue(items: readonly { command: Command; issued_at: string }[]): Promise<OutboxEntry[]> {
    const tx = this.db.transaction(['meta', 'outbox'], 'readwrite');
    const meta = tx.objectStore('meta');
    const outbox = tx.objectStore('outbox');
    let next = (await req(meta.get('next_seq'))) as number | undefined;
    if (next === undefined) throw new Error('sync storage has no client identity');
    const entries = items.map(({ command, issued_at }) => {
      const entry: OutboxEntry = { client_seq: next!++, command, issued_at };
      outbox.put(entry);
      return entry;
    });
    meta.put(next, 'next_seq');
    await done(tx);
    return entries;
  }

  async removeOutbox(clientSeqs: readonly number[]): Promise<void> {
    if (clientSeqs.length === 0) return;
    const tx = this.db.transaction('outbox', 'readwrite');
    const outbox = tx.objectStore('outbox');
    for (const seq of clientSeqs) outbox.delete(seq);
    await done(tx);
  }

  /** Moves commands from the outbox to the rejected list. */
  async reject(entries: readonly RejectedEntry[]): Promise<void> {
    if (entries.length === 0) return;
    const tx = this.db.transaction(['outbox', 'rejected'], 'readwrite');
    for (const entry of entries) {
      tx.objectStore('outbox').delete(entry.client_seq);
      tx.objectStore('rejected').put(entry);
    }
    await done(tx);
  }

  /** Re-queues a rejected command under a new client_seq; null when it is no longer listed. */
  async retry(clientSeq: number, issuedAt: string): Promise<OutboxEntry | null> {
    const tx = this.db.transaction(['meta', 'outbox', 'rejected'], 'readwrite');
    const rejected = tx.objectStore('rejected');
    const meta = tx.objectStore('meta');
    const [old, next] = await Promise.all([
      req(rejected.get(clientSeq)) as Promise<RejectedEntry | undefined>,
      req(meta.get('next_seq')) as Promise<number | undefined>,
    ]);
    if (old === undefined || next === undefined) {
      await done(tx);
      return null;
    }
    const entry: OutboxEntry = { client_seq: next, command: old.command, issued_at: issuedAt };
    rejected.delete(clientSeq);
    tx.objectStore('outbox').put(entry);
    meta.put(next + 1, 'next_seq');
    await done(tx);
    return entry;
  }

  async discard(clientSeq: number): Promise<void> {
    const tx = this.db.transaction('rejected', 'readwrite');
    tx.objectStore('rejected').delete(clientSeq);
    await done(tx);
  }

  /** Replaces the whole cache with a snapshot's tables. */
  async writeSnapshot(meta: CacheMeta, tables: Tables): Promise<void> {
    const tx = this.db.transaction(['meta', 'rows'], 'readwrite');
    replaceRows(tx.objectStore('rows'), tables);
    const store = tx.objectStore('meta');
    store.put(meta.server_id, 'server_id');
    store.put(meta.schema_version, 'schema_version');
    store.put(meta.cursor, 'cursor');
    await done(tx);
  }

  /**
   * Brings the cache from cursor `from` to `to` with the row changes seen in between. Tabs share
   * the cache but each follows its own feed, so the stored cursor is checked first:
   * - another server's cache, or none (another tab discarded it): skipped, returns false;
   * - stored cursor beyond `to` (another tab is ahead and wrote these rows too): skipped;
   * - stored cursor before `from` (another tab stored an older snapshot over this tab's earlier
   *   writes): `changes` would leave a gap, so the whole `base` is written instead.
   */
  async writeChanges(
    meta: { server_id: string; from: number; to: number },
    changes: Iterable<RowChange>,
    base: Tables,
  ): Promise<boolean> {
    const tx = this.db.transaction(['meta', 'rows'], 'readwrite');
    const store = tx.objectStore('meta');
    const [serverId, cursor] = await Promise.all([
      req(store.get('server_id')),
      req(store.get('cursor')) as Promise<number | undefined>,
    ]);
    if (serverId !== meta.server_id || cursor === undefined || cursor > meta.to) {
      await done(tx);
      return false;
    }
    const rows = tx.objectStore('rows');
    if (cursor < meta.from) {
      replaceRows(rows, base);
    } else {
      for (const { table, id, row } of changes) {
        if (row === null) rows.delete([table, id]);
        else rows.put({ table, id, row });
      }
    }
    store.put(meta.to, 'cursor');
    await done(tx);
    return true;
  }

  /** Discards the cached base; identity, outbox, and rejected list stay. */
  async clearCache(): Promise<void> {
    const tx = this.db.transaction(['meta', 'rows'], 'readwrite');
    tx.objectStore('rows').clear();
    const meta = tx.objectStore('meta');
    for (const key of ['server_id', 'schema_version', 'cursor']) meta.delete(key);
    await done(tx);
  }
}
