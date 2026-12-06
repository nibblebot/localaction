// The client sync engine (contract §5 "Client obligations", §8). Base = server rows from a snapshot
// plus feed changes in seq order; visible = base with every outbox command re-applied in client_seq
// order, mirrored into a Solid store. See index.ts for the public API.
import { createStore, type StoreSetter } from 'solid-js';
import {
  SCHEMA_VERSION,
  TABLES,
  type ApiError,
  type Change,
  type Command,
  type Hello,
  type PushResponse,
  type RowChange,
  type Snapshot,
  type TableName,
} from '../contract.ts';
import { emptyTables, type Tables } from '../model/tree.ts';
import { replay, type Touched } from './apply.ts';
import { SyncStore, type CacheMeta } from './idb.ts';
import { Outbox, type OutboxEntry, type RejectedEntry } from './outbox.ts';
import { SseParser } from './sse.ts';

/** Connection phase for the sync badge. */
export type SyncPhase = 'connecting' | 'live' | 'offline' | 'unauthorized' | 'server_outdated';

/** Reactive sync state (a Solid store; every field is tracked). */
export interface SyncStatus {
  /**
   * `connecting` while (re)connecting or backing off, `live` once the feed said hello, `offline`
   * while the network switch is off or after `close()`, `unauthorized` after a 401 or with no
   * token, `server_outdated` when the server's schema is older than this build (sync stops).
   */
  phase: SyncPhase;
  /** Commands not yet acknowledged, including ones still being written to IndexedDB. */
  pendingCount: number;
  /** Ids of rows touched by pending commands; the UI marks them (§5 "Pending marks"). */
  pendingIds: Record<string, true>;
  /** Hard-rejected commands in client_seq order; `retry` or `discard` each. */
  rejected: RejectedEntry[];
  /** Result of `navigator.storage.persist()`; null until known or when unavailable. */
  persisted: boolean | null;
  /** Highest change seq in the base; null before the first snapshot. */
  cursor: number | null;
  /** This profile's client id; null until IndexedDB is open. */
  clientId: string | null;
  /** Server the base came from; null before the first snapshot. */
  serverId: string | null;
}

/** Time source and timers; injectable so tests can drive backoff and the liveness timeout. */
export interface Clock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

export interface SyncEngineOptions {
  /** Server origin, e.g. `http://127.0.0.1:43211/`. Default: the page's origin. */
  baseUrl?: string;
  /** Bearer token; null shows as `unauthorized` until `setToken()`. */
  token: string | null;
  /** IndexedDB database name. Default `localaction`. */
  dbName?: string;
  /** Schema version this build speaks. Default `SCHEMA_VERSION`. */
  schemaVersion?: number;
  /** Default `globalThis.indexedDB`. */
  indexedDB?: IDBFactory;
  /** Default `globalThis.fetch`. */
  fetch?: FetchFn;
  /** Constructor for cross-tab notices; null disables them. Default `globalThis.BroadcastChannel`. */
  BroadcastChannel?: (new (name: string) => BroadcastChannel) | null;
  /** Default: `Date.now` and the global timers. */
  clock?: Clock;
  /** Initial network switch. Default `navigator.onLine`, else true. */
  online?: boolean;
  /** Source of `online`/`offline` events; null ignores them. Default `globalThis.window`. */
  window?: Pick<EventTarget, 'addEventListener' | 'removeEventListener'> | null;
  /** Default `navigator.storage`; null skips the persistence request. */
  storage?: { persist(): Promise<boolean> } | null;
  /**
   * Called when the server's schema is newer than this build, after the outbox was flushed and
   * the cache discarded; the app reloads its assets here (§8). The engine then re-snapshots.
   */
  onReloadRequired?: (serverSchemaVersion: number) => void;
  /** Background failures (IndexedDB writes). Default `console.error`. */
  onError?: (error: unknown) => void;
  /** Reconnect and push retry backoff: initial delay doubling up to max. Default 500 ms / 30 s. */
  backoff?: { initialMs?: number; maxMs?: number };
  /** A feed silent this long is dead (§5 Liveness); also bounds snapshot and push. Default 45 s. */
  livenessMs?: number;
  /** Delay before feed changes are written to the cache, batching bursts. Default 100 ms. */
  persistDelayMs?: number;
  /** Commands per push request, at most 100 (§5). Default 100. */
  batchSize?: number;
  /** Generates a new client_id for fresh storage. Default `crypto.randomUUID`. */
  newClientId?: () => string;
}

type LooseTables = Record<TableName, Record<string, Record<string, unknown>>>;

/** Unwinds a loop whose generation ended (restart, halt, close). */
class Superseded extends Error {}

const MAX_BATCH = 100;
const CHANNEL_MESSAGE = 'queues';

const systemClock: Clock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
};

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

function cloneValue<T>(value: T): T {
  return typeof value === 'object' && value !== null ? structuredClone(value) : value;
}

function bySeq<T extends { client_seq: number }>(a: T, b: T): number {
  return a.client_seq - b.client_seq;
}

async function readError(res: Response): Promise<ApiError> {
  try {
    const body = (await res.json()) as { error?: ApiError };
    if (body.error) return body.error;
  } catch {
    // not the contract's error shape
  }
  return { code: `http_${res.status}`, message: res.statusText };
}

/**
 * The sync engine. Construct one per tab; it opens IndexedDB, shows the cached base plus the
 * outbox at once, and syncs while the network switch is on and a token is set.
 */
export class SyncEngine {
  /** Visible state: base plus pending commands. Reactive per table, row, and column. */
  readonly tables: Tables;
  /** Reactive sync status for the shell badge. */
  readonly status: SyncStatus;
  /** Resolves once IndexedDB is loaded (cache, outbox, rejected list, client id). */
  readonly ready: Promise<void>;
  /** Schema version this engine declares in pushes and expects from the server. */
  readonly schemaVersion: number;

  private readonly setTables: StoreSetter<Tables>;
  private readonly setStatus: StoreSetter<SyncStatus>;
  private readonly baseUrl: string;
  private readonly fetchFn: FetchFn;
  private readonly clock: Clock;
  private readonly channelCtor: (new (name: string) => BroadcastChannel) | null;
  private readonly win: SyncEngineOptions['window'];
  private readonly onReloadRequired: ((version: number) => void) | undefined;
  private readonly onError: (error: unknown) => void;
  private readonly backoffInitial: number;
  private readonly backoffMax: number;
  private readonly livenessMs: number;
  private readonly persistDelayMs: number;
  private readonly maxBatch: number;
  private readonly dbName: string;

  private token: string | null;
  private online: boolean;
  private closed = false;
  private halted: 'unauthorized' | 'server_outdated' | null = null;
  private live = false;
  /** Connection generation; bumping it retires every running loop. */
  private gen = 0;
  private aborts = new Set<AbortController>();
  private sleepers = new Set<() => void>();
  private pushingGen: number | null = null;
  private batchLimit: number;
  /** A newer server schema the engine has adapted to (§8), so it stops triggering a reload. */
  private acceptedVersion: number | null = null;
  private upgradeTo: number | null = null;

  private db: SyncStore | null = null;
  private channel: BroadcastChannel | null = null;
  private clientId = '';
  private cache: CacheMeta | null = null;
  private base: Tables = emptyTables();
  private visible: Tables = this.base;
  private lastTouched: Touched | null = null;
  private readonly outbox = new Outbox();
  /** Applied optimistically, waiting for IndexedDB to assign a client_seq. */
  private provisional: { command: Command; issued_at: string }[] = [];
  private rejected: RejectedEntry[] = [];
  /** Settles after every queue write issued so far. */
  private writes: Promise<void> = Promise.resolve();
  /** Cache writes, serialized. */
  private persistChain: Promise<void> = Promise.resolve();
  /** Feed row changes not yet in the cache, from cursor `persistedTo` up to the base cursor. */
  private dirty = new Map<string, RowChange>();
  private persistedTo = 0;
  private persistTimer: unknown = null;
  private readonly onOnline = (): void => this.setOnline(true);
  private readonly onOffline = (): void => this.setOnline(false);

  constructor(options: SyncEngineOptions) {
    const nav = globalThis.navigator as Navigator | undefined;
    this.schemaVersion = options.schemaVersion ?? SCHEMA_VERSION;
    this.baseUrl = options.baseUrl ?? new URL('/', globalThis.location.href).href;
    const fetchFn = options.fetch ?? ((url, init) => globalThis.fetch(url, init));
    this.fetchFn = fetchFn;
    this.clock = options.clock ?? systemClock;
    this.channelCtor =
      options.BroadcastChannel === undefined
        ? (globalThis.BroadcastChannel ?? null)
        : options.BroadcastChannel;
    this.win =
      options.window === undefined
        ? typeof window === 'undefined'
          ? null
          : window
        : options.window;
    this.onReloadRequired = options.onReloadRequired;
    this.onError = options.onError ?? ((error) => console.error('sync:', error));
    this.backoffInitial = options.backoff?.initialMs ?? 500;
    this.backoffMax = options.backoff?.maxMs ?? 30_000;
    this.livenessMs = options.livenessMs ?? 45_000;
    this.persistDelayMs = options.persistDelayMs ?? 100;
    this.maxBatch = Math.min(MAX_BATCH, Math.max(1, options.batchSize ?? MAX_BATCH));
    this.batchLimit = this.maxBatch;
    this.dbName = options.dbName ?? 'localaction';
    this.token = options.token;
    this.online = options.online ?? nav?.onLine ?? true;

    const [tables, setTables] = createStore<Tables>(emptyTables());
    this.tables = tables;
    this.setTables = setTables;
    const [status, setStatus] = createStore<SyncStatus>({
      phase: this.phase(),
      pendingCount: 0,
      pendingIds: {},
      rejected: [],
      persisted: null,
      cursor: null,
      clientId: null,
      serverId: null,
    });
    this.status = status;
    this.setStatus = setStatus;

    this.win?.addEventListener('online', this.onOnline);
    this.win?.addEventListener('offline', this.onOffline);
    const storage = options.storage === undefined ? nav?.storage : options.storage;
    if (storage && typeof storage.persist === 'function') {
      storage.persist().then(
        (persisted) => this.setStatus((s) => void (s.persisted = persisted)),
        () => this.setStatus((s) => void (s.persisted = false)),
      );
    }
    this.ready = this.init(options.indexedDB ?? globalThis.indexedDB, options.newClientId);
    this.ready.catch(this.onError);
  }

  // ── Public API ────────────────────────────────────────────────────────────────────────────────

  /** The visible state as plain immutable tables, current synchronously (unlike the store). */
  current(): Tables {
    return this.visible;
  }

  /**
   * Applies `command` optimistically right away and appends it to the outbox. Resolves with its
   * `client_seq` once it is persisted (client_seq, next seq, and entry in one IndexedDB
   * transaction); it is then pushed whenever the feed is live.
   */
  enqueue(command: Command): Promise<number> {
    if (this.closed) return Promise.reject(new Error('sync engine is closed'));
    const pending = { command: structuredClone(command), issued_at: this.isoNow() };
    this.provisional.push(pending);
    this.recompute([]);
    const result = this.ready
      .then(() => this.store().enqueue([pending]))
      .then(
        ([entry]) => {
          this.provisional = this.provisional.filter((p) => p !== pending);
          this.outbox.add(entry!);
          this.recompute([]);
          this.broadcast();
          this.kickPush();
          return entry!.client_seq;
        },
        (error: unknown) => {
          this.provisional = this.provisional.filter((p) => p !== pending);
          this.recompute([]);
          throw error;
        },
      );
    this.trackWrite(result);
    return result;
  }

  /** Re-queues a rejected command under a new client_seq; resolves with it (null if gone). */
  async retry(clientSeq: number): Promise<number | null> {
    await this.ready;
    const write = this.store().retry(clientSeq, this.isoNow());
    this.trackWrite(write);
    const entry = await write;
    this.rejected = this.rejected.filter((r) => r.client_seq !== clientSeq);
    if (entry) this.outbox.add(entry);
    this.recompute([]);
    this.broadcast();
    this.kickPush();
    return entry?.client_seq ?? null;
  }

  /** Drops a rejected command for good. */
  async discard(clientSeq: number): Promise<void> {
    await this.ready;
    const write = this.store().discard(clientSeq);
    this.trackWrite(write);
    await write;
    this.rejected = this.rejected.filter((r) => r.client_seq !== clientSeq);
    this.syncStatus();
    this.broadcast();
  }

  /** Sets the bearer token and reconnects (resumes after `unauthorized`). */
  setToken(token: string | null): void {
    this.token = token;
    if (this.halted === 'unauthorized') this.halted = null;
    this.restart();
  }

  /** The network switch: off aborts the feed and any push; on reconnects from the cursor. */
  setOnline(online: boolean): void {
    if (online === this.online) return;
    this.online = online;
    this.restart();
  }

  /** Stops syncing, writes pending cache updates, and closes IndexedDB and the tab channel. */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.restart();
    this.win?.removeEventListener('online', this.onOnline);
    this.win?.removeEventListener('offline', this.onOffline);
    this.channel?.close();
    await this.ready.catch(() => {});
    if (this.persistTimer !== null) this.clock.clearTimeout(this.persistTimer);
    this.persistDirty();
    await this.writes;
    await this.persistChain;
    this.db?.close();
  }

  // ── Startup and connection control ────────────────────────────────────────────────────────────

  private async init(factory: IDBFactory, newClientId?: () => string): Promise<void> {
    const db = await SyncStore.open(factory, this.dbName);
    if (this.closed) {
      db.close();
      return;
    }
    this.db = db;
    this.clientId = await db.clientId(newClientId ?? (() => crypto.randomUUID()));
    const cache = await db.loadCache();
    if (cache?.meta.schema_version === this.schemaVersion) {
      this.base = cache.tables;
      this.cache = cache.meta;
      this.persistedTo = cache.meta.cursor;
    } else if (cache) {
      // Built from another schema version (§8): discard it.
      await db.clearCache();
    }
    if (this.channelCtor) {
      this.channel = new this.channelCtor(`localaction-sync:${this.dbName}`);
      this.channel.onmessage = () => void this.reloadQueues();
    }
    const { outbox, rejected } = await db.loadQueues();
    for (const entry of outbox) this.outbox.add(entry);
    this.rejected = rejected.sort(bySeq);
    this.setStatus((s) => {
      s.clientId = this.clientId;
      s.cursor = this.cache?.cursor ?? null;
      s.serverId = this.cache?.server_id ?? null;
    });
    this.recompute('all');
    this.restart();
  }

  private store(): SyncStore {
    if (!this.db) throw new Error('sync storage is not open');
    return this.db;
  }

  private phase(): SyncPhase {
    if (this.halted) return this.halted;
    if (this.token === null) return 'unauthorized';
    if (this.closed || !this.online) return 'offline';
    return this.live ? 'live' : 'connecting';
  }

  /** Retires every running loop and starts a fresh connection when sync is allowed. */
  private restart(): void {
    this.gen++;
    for (const abort of this.aborts) abort.abort();
    this.aborts.clear();
    for (const wake of this.sleepers) wake();
    this.sleepers.clear();
    this.live = false;
    if (!this.closed && this.db && this.online && this.token !== null && !this.halted) {
      void this.connectLoop(this.gen);
    }
    this.syncStatus();
  }

  private halt(reason: 'unauthorized' | 'server_outdated'): void {
    this.halted = reason;
    this.restart();
  }

  private backoff(attempt: number): number {
    return Math.min(this.backoffMax, this.backoffInitial * 2 ** attempt);
  }

  /** Waits `ms`, or less when the generation ends; throws Superseded if it did. */
  private async sleep(ms: number, gen: number): Promise<void> {
    const { promise, resolve } = Promise.withResolvers<void>();
    const timer = this.clock.setTimeout(() => {
      this.sleepers.delete(wake);
      resolve();
    }, ms);
    const wake = (): void => {
      this.clock.clearTimeout(timer);
      resolve();
    };
    this.sleepers.add(wake);
    await promise;
    if (gen !== this.gen) throw new Superseded();
  }

  /**
   * One request with the bearer header, aborted when the generation ends or after `deadlineMs`
   * without completing `read`. A 401 halts sync as `unauthorized`.
   */
  private async request<T>(
    path: string,
    init: RequestInit,
    gen: number,
    read: (res: Response, abort: AbortController) => Promise<T>,
    deadlineMs: number | null = this.livenessMs,
  ): Promise<T> {
    if (gen !== this.gen) throw new Superseded();
    const abort = new AbortController();
    this.aborts.add(abort);
    const timer =
      deadlineMs === null ? null : this.clock.setTimeout(() => abort.abort(), deadlineMs);
    try {
      const headers = new Headers(init.headers);
      headers.set('authorization', `Bearer ${this.token ?? ''}`);
      const url = new URL(`api/v1/${path}`, this.baseUrl).href;
      const res = await this.fetchFn(url, { ...init, headers, signal: abort.signal });
      if (gen !== this.gen) {
        void res.body?.cancel().catch(() => {});
        throw new Superseded();
      }
      if (res.status === 401) {
        void res.body?.cancel().catch(() => {});
        this.halt('unauthorized');
        throw new Superseded();
      }
      return await read(res, abort);
    } finally {
      if (timer !== null) this.clock.clearTimeout(timer);
      abort.abort();
      this.aborts.delete(abort);
    }
  }

  /** Accepts the server's schema version, or reacts to a mismatch (§8) and returns false. */
  private versionOk(version: number): boolean {
    if (version === this.schemaVersion || version === this.acceptedVersion) return true;
    if (version < this.schemaVersion) {
      this.halt('server_outdated');
    } else if (this.upgradeTo !== version) {
      this.upgradeTo = version;
      this.restart();
    }
    return false;
  }

  private async connectLoop(gen: number): Promise<void> {
    for (let attempt = 0; gen === this.gen;) {
      try {
        if (this.upgradeTo !== null) await this.upgrade(this.upgradeTo, gen);
        if (this.cache === null) await this.bootstrap(gen);
        if (await this.stream(gen)) attempt = 0;
      } catch (error) {
        if (error instanceof Superseded || gen !== this.gen) return;
        // Network failure, abort, bad status: reconnect from the cursor after a backoff.
      }
      if (gen !== this.gen) return;
      this.setLive(false, gen);
      try {
        await this.sleep(this.backoff(attempt++), gen);
      } catch {
        return;
      }
    }
  }

  private setLive(live: boolean, gen: number): void {
    if (gen !== this.gen || this.live === live) return;
    this.live = live;
    this.syncStatus();
    if (live) this.kickPush();
  }

  // ── Snapshot and change feed ──────────────────────────────────────────────────────────────────

  private async bootstrap(gen: number): Promise<void> {
    const snapshot = await this.request('snapshot', {}, gen, async (res) => {
      if (!res.ok) throw new Error(`snapshot: HTTP ${res.status}`);
      return (await res.json()) as Snapshot;
    });
    if (gen !== this.gen) throw new Superseded();
    if (!this.versionOk(snapshot.schema_version)) throw new Superseded();
    this.loadSnapshot(snapshot);
  }

  private loadSnapshot(snapshot: Snapshot): void {
    const tables = emptyTables() as unknown as Record<TableName, Record<string, unknown>>;
    for (const table of TABLES) {
      for (const row of snapshot.tables[table] ?? []) tables[table][row.id] = row;
    }
    const meta: CacheMeta = {
      server_id: snapshot.server_id,
      schema_version: snapshot.schema_version,
      cursor: snapshot.cursor,
    };
    this.base = tables as unknown as Tables;
    this.cache = meta;
    this.dirty.clear();
    this.persistedTo = meta.cursor;
    this.retire(this.outbox.onSnapshot(meta.cursor));
    const db = this.store();
    const base = this.base;
    this.persistChain = this.persistChain
      .then(() => db.writeSnapshot(meta, base))
      .catch(this.onError);
    this.setStatus((s) => {
      s.cursor = meta.cursor;
      s.serverId = meta.server_id;
    });
    this.recompute('all');
  }

  /** The cache no longer matches the server: take a new snapshot and resend everything. */
  private invalidateCache(): void {
    this.cache = null;
    this.outbox.clearAcks();
  }

  /**
   * Streams the feed from the cursor; returns whether it got as far as `hello`. No overall
   * deadline: the liveness timer (§5) is re-armed by every chunk, pings included.
   */
  private stream(gen: number): Promise<boolean> {
    const after = this.cache?.cursor ?? 0;
    const init = { headers: { accept: 'text/event-stream' } };
    return this.request(
      `changes?after=${after}`,
      init,
      gen,
      async (res, abort) => {
        if (!res.ok || !res.body) throw new Error(`change feed: HTTP ${res.status}`);
        const reader = res.body.getReader();
        const parser = new SseParser();
        let hello = false;
        // Liveness (§5): no bytes for livenessMs means the stream is dead.
        let timer = this.clock.setTimeout(() => abort.abort(), this.livenessMs);
        try {
          for (;;) {
            const { value, done } = await reader.read();
            if (done || gen !== this.gen) return hello;
            this.clock.clearTimeout(timer);
            timer = this.clock.setTimeout(() => abort.abort(), this.livenessMs);
            let batch: Change[] = [];
            for (const event of parser.push(value)) {
              if (event.event === 'change') {
                // `hello` comes first; nothing is applied before its server_id is checked.
                if (hello) batch.push(JSON.parse(event.data) as Change);
                continue;
              }
              this.applyChanges(batch);
              batch = [];
              if (gen !== this.gen) return hello;
              if (event.event === 'hello') {
                const data = JSON.parse(event.data) as Hello;
                if (!this.versionOk(data.schema_version)) return hello;
                if (data.server_id !== this.cache?.server_id) {
                  this.invalidateCache();
                  return hello;
                }
                hello = true;
                this.setLive(true, gen);
              } else if (event.event === 'reset') {
                this.invalidateCache();
                return hello;
              }
            }
            this.applyChanges(batch);
          }
        } finally {
          this.clock.clearTimeout(timer);
          void reader.cancel().catch(() => {});
        }
      },
      null,
    );
  }

  /** Folds feed changes into the base in seq order and retires the outbox entries they ack. */
  private applyChanges(changes: readonly Change[]): void {
    const cache = this.cache;
    if (!cache || changes.length === 0) return;
    const base = { ...this.base } as unknown as Record<TableName, Record<string, unknown>>;
    const copied = new Set<TableName>();
    const touched: [TableName, string][] = [];
    const retired: number[] = [];
    let cursor = cache.cursor;
    for (const change of changes) {
      if (change.seq <= cursor) continue;
      for (const rowChange of change.rows) {
        const { table, id, row } = rowChange;
        if (!TABLES.includes(table)) continue;
        if (!copied.has(table)) {
          base[table] = { ...base[table] };
          copied.add(table);
        }
        if (row === null) delete base[table][id];
        else base[table][id] = row;
        touched.push([table, id]);
        this.dirty.set(`${table}/${id}`, rowChange);
      }
      cursor = change.seq;
      const acked = this.outbox.onChange(change, this.clientId);
      if (acked !== null) retired.push(acked);
    }
    if (cursor === cache.cursor) return;
    this.base = base as unknown as Tables;
    this.cache = { ...cache, cursor };
    retired.push(...this.outbox.onCursor(cursor));
    this.retire(retired);
    this.setStatus((s) => void (s.cursor = cursor));
    this.recompute(touched);
    this.schedulePersist();
  }

  private schedulePersist(): void {
    if (this.persistTimer !== null) return;
    this.persistTimer = this.clock.setTimeout(() => {
      this.persistTimer = null;
      this.persistDirty();
    }, this.persistDelayMs);
  }

  private persistDirty(): void {
    const cache = this.cache;
    if (!cache || !this.db || this.dirty.size === 0) return;
    const db = this.db;
    const rows = [...this.dirty.values()];
    const base = this.base;
    const meta = { server_id: cache.server_id, from: this.persistedTo, to: cache.cursor };
    this.dirty = new Map();
    this.persistedTo = cache.cursor;
    this.persistChain = this.persistChain
      .then(() => db.writeChanges(meta, rows, base))
      .then(noop, this.onError);
  }

  // ── Push ──────────────────────────────────────────────────────────────────────────────────────

  private kickPush(): void {
    if (!this.live || this.pushingGen === this.gen) return;
    void this.pushLoop(this.gen);
  }

  private async pushLoop(gen: number): Promise<void> {
    this.pushingGen = gen;
    try {
      for (let attempt = 0; gen === this.gen && this.live;) {
        const batch = this.outbox.unacked(this.batchLimit);
        if (batch.length === 0) return;
        if (await this.pushBatch(batch, gen)) attempt = 0;
        else await this.sleep(this.backoff(attempt++), gen);
      }
    } catch (error) {
      if (!(error instanceof Superseded)) this.onError(error);
    } finally {
      if (this.pushingGen === gen) this.pushingGen = null;
    }
  }

  /**
   * Pushes one batch. Returns false when the outcome is ambiguous (network failure, abort, 5xx):
   * the batch is resent whole with its original client_seqs (§5 Retry).
   */
  private async pushBatch(batch: readonly OutboxEntry[], gen: number): Promise<boolean> {
    const body = JSON.stringify({
      client_id: this.clientId,
      schema_version: this.schemaVersion,
      commands: batch.map((e) => ({ ...e.command, client_seq: e.client_seq })),
    });
    const init = { method: 'POST', headers: { 'content-type': 'application/json' }, body };
    let response: { status: number; body?: PushResponse; error?: ApiError };
    try {
      response = await this.request('push', init, gen, async (res) => {
        if (res.status === 400 || res.status === 413) {
          return { status: res.status, error: await readError(res) };
        }
        if (!res.ok) return { status: res.status };
        return { status: res.status, body: (await res.json()) as PushResponse };
      });
    } catch (error) {
      if (error instanceof Superseded) throw error;
      return false;
    }
    if (response.error) {
      // The request itself was refused (e.g. too large). Split the batch; a single command that
      // is still refused can never succeed, so it goes to the rejected list.
      if (batch.length > 1) {
        this.batchLimit = Math.max(1, Math.floor(batch.length / 2));
      } else {
        this.moveToRejected([{ ...batch[0]!, error: response.error }]);
        this.recompute([]);
        this.batchLimit = this.maxBatch;
      }
      return true;
    }
    if (!response.body) return false;
    this.batchLimit = this.maxBatch;
    const outcome = this.outbox.onPushResults(response.body.results, this.cache?.cursor ?? null);
    this.retire(outcome.retired);
    this.moveToRejected(outcome.rejected);
    if (outcome.retired.length > 0 || outcome.rejected.length > 0) this.recompute([]);
    this.versionOk(response.body.schema_version);
    return true;
  }

  /**
   * §8, server newer than this build: flush the outbox, discard the cache, let the app reload its
   * assets, then (back in the connect loop) take a fresh snapshot.
   */
  private async upgrade(version: number, gen: number): Promise<void> {
    this.acceptedVersion = version;
    for (let attempt = 0; ;) {
      await this.writes;
      if (gen !== this.gen) throw new Superseded();
      const batch = this.outbox.unacked(this.batchLimit);
      if (batch.length === 0) {
        if (this.provisional.length === 0) break;
        continue;
      }
      if (await this.pushBatch(batch, gen)) attempt = 0;
      else await this.sleep(this.backoff(attempt++), gen);
    }
    this.upgradeTo = null;
    this.cache = null;
    this.dirty.clear();
    const db = this.store();
    this.persistChain = this.persistChain.then(() => db.clearCache()).catch(this.onError);
    await this.persistChain;
    this.onReloadRequired?.(version);
  }

  // ── Outbox and rejected list ──────────────────────────────────────────────────────────────────

  private trackWrite(write: Promise<unknown>): void {
    this.writes = this.writes.then(() => write.then(noop, noop));
  }

  /** Deletes retired entries from IndexedDB and tells other tabs. */
  private retire(clientSeqs: readonly number[]): void {
    if (clientSeqs.length === 0 || !this.db) return;
    const write = this.db.removeOutbox(clientSeqs).then(() => this.broadcast(), this.onError);
    this.trackWrite(write);
  }

  private moveToRejected(entries: readonly RejectedEntry[]): void {
    if (entries.length === 0 || !this.db) return;
    this.outbox.remove(entries.map((e) => e.client_seq));
    this.rejected = [...this.rejected, ...entries].sort(bySeq);
    // Reload afterwards: a reload already in flight read storage before this write.
    const write = this.db.reject(entries).then(() => {
      this.broadcast();
      return this.reloadQueues();
    }, this.onError);
    this.trackWrite(write);
  }

  private broadcast(): void {
    if (!this.closed) this.channel?.postMessage(CHANNEL_MESSAGE);
  }

  /** Another tab changed the outbox or rejected list: reload both from IndexedDB. */
  private async reloadQueues(): Promise<void> {
    if (this.closed || !this.db) return;
    const { outbox, rejected } = await this.db.loadQueues();
    if (this.closed) return;
    this.outbox.load(
      outbox,
      rejected.map((r) => r.client_seq),
    );
    this.rejected = rejected.sort(bySeq);
    this.recompute([]);
    this.kickPush();
  }

  // ── Visible state ─────────────────────────────────────────────────────────────────────────────

  /**
   * Rebuilds the visible tables (base + outbox replay) and writes the difference into the store.
   * Only rows the base change, the previous replay, or this replay touched can differ.
   */
  private recompute(baseTouched: readonly [TableName, string][] | 'all'): void {
    const entries = [...this.outbox.entries, ...this.provisional];
    const prev = this.visible;
    const draft = entries.length === 0 ? null : replay(this.base, entries);
    const next = draft ? draft.tables : this.base;
    const affected = new Map<TableName, Set<string>>(TABLES.map((t) => [t, new Set()]));
    if (baseTouched === 'all') {
      for (const table of TABLES) {
        const ids = affected.get(table)!;
        for (const id in prev[table]) ids.add(id);
        for (const id in next[table]) ids.add(id);
      }
    } else {
      for (const [table, id] of baseTouched) affected.get(table)!.add(id);
      for (const touched of [this.lastTouched, draft?.touched]) {
        if (!touched) continue;
        for (const table of TABLES) for (const id of touched[table]) affected.get(table)!.add(id);
      }
    }
    this.visible = next;
    this.lastTouched = draft?.touched ?? null;
    // Rows are plain JSON objects; index them by column name for the per-column diff. The store
    // mirrors `prev`, so a row object that did not change identity needs no write.
    const source = next as unknown as LooseTables;
    const before = prev as unknown as LooseTables;
    this.setTables((s) => {
      for (const [table, ids] of affected) {
        const target = (s as unknown as LooseTables)[table];
        for (const id of ids) {
          const row = source[table][id];
          if (row === before[table][id]) continue;
          const current = target[id];
          if (row === undefined) {
            if (current !== undefined) delete target[id];
          } else if (current === undefined) {
            target[id] = structuredClone(row);
          } else {
            for (const key in row) {
              if (!sameValue(current[key], row[key])) current[key] = cloneValue(row[key]);
            }
            for (const key in current) if (!(key in row)) delete current[key];
          }
        }
      }
    });
    this.syncStatus();
  }

  private syncStatus(): void {
    const ids: Record<string, true> = {};
    for (const entry of this.outbox.entries) ids[entry.command.id] = true;
    for (const entry of this.provisional) ids[entry.command.id] = true;
    const phase = this.phase();
    const pendingCount = this.outbox.size + this.provisional.length;
    const rejected = this.rejected;
    this.setStatus((s) => {
      s.phase = phase;
      s.pendingCount = pendingCount;
      for (const id in s.pendingIds) if (!ids[id]) delete s.pendingIds[id];
      for (const id in ids) if (!s.pendingIds[id]) s.pendingIds[id] = true;
      if (!sameValue(s.rejected, rejected)) s.rejected = structuredClone(rejected);
    });
  }

  private isoNow(): string {
    return new Date(this.clock.now()).toISOString();
  }
}

function noop(): void {}
