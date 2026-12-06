// Shared helpers for sync tests: engines on throwaway fake-indexeddb factories, polling, a manual
// clock, and snapshot-to-tables conversion.
import { IDBFactory } from 'fake-indexeddb';
import { flush } from 'solid-js';
import { TABLES, type Snapshot } from '../../src/contract.ts';
import { emptyTables, type Tables } from '../../src/model/tree.ts';
import { SyncEngine, type Clock, type SyncEngineOptions } from '../../src/sync/index.ts';

export interface TestEngineOptions extends Partial<SyncEngineOptions> {
  /** Server base URL and token; omitted for an engine that never reaches a server. */
  server?: { url: string; token: string };
}

const engines = new Set<SyncEngine>();

/**
 * An engine with test defaults: a fresh in-memory IndexedDB (pass `indexedDB` + `dbName` to share
 * one, as two tabs or a reload do), no window events, no storage persistence, fast backoff.
 */
export function makeEngine(options: TestEngineOptions = {}): SyncEngine {
  const { server, ...rest } = options;
  const engine = new SyncEngine({
    baseUrl: server?.url ?? 'http://127.0.0.1:9/',
    token: server?.token ?? null,
    indexedDB: new IDBFactory(),
    dbName: `test-${crypto.randomUUID()}`,
    window: null,
    storage: null,
    backoff: { initialMs: 20, maxMs: 200 },
    persistDelayMs: 5,
    onError: (error) => {
      throw error;
    },
    ...rest,
  });
  engines.add(engine);
  return engine;
}

/** Closes every engine made by `makeEngine` that is still open (for `afterEach`). */
export async function closeEngines(): Promise<void> {
  await Promise.all([...engines].map((e) => e.close()));
  engines.clear();
}

/** Polls `check` until it returns true; fails with `label` after `timeoutMs`. */
export async function waitFor(
  label: string,
  check: () => boolean,
  timeoutMs = 5000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for: ${label}`);
    await Bun.sleep(5);
  }
}

/** A snapshot's rows as table maps, comparable with `engine.current()`. */
export function tablesOf(snapshot: Snapshot): Tables {
  const tables = emptyTables() as unknown as Record<string, Record<string, unknown>>;
  for (const table of TABLES) {
    for (const row of snapshot.tables[table]) tables[table]![row.id] = row;
  }
  return tables as unknown as Tables;
}

/** The engine's reactive store as plain data, after Solid's pending writes land. */
export function storeContents(engine: SyncEngine): Tables {
  flush();
  return JSON.parse(JSON.stringify(engine.tables)) as Tables;
}

/** A manual clock: timers fire only when `advance` passes their due time. */
export class ManualClock implements Clock {
  private time = Date.parse('2026-12-06T09:00:00.000Z');
  private readonly timers = new Map<number, { at: number; fn: () => void }>();
  private nextId = 1;

  now(): number {
    return this.time;
  }

  setTimeout(fn: () => void, ms: number): number {
    const id = this.nextId++;
    this.timers.set(id, { at: this.time + ms, fn });
    return id;
  }

  clearTimeout(handle: unknown): void {
    this.timers.delete(handle as number);
  }

  /** Moves time forward, firing due timers in order. */
  advance(ms: number): void {
    const end = this.time + ms;
    for (;;) {
      let due: [number, { at: number; fn: () => void }] | undefined;
      for (const entry of this.timers) {
        if (entry[1].at <= end && (!due || entry[1].at < due[1].at)) due = entry;
      }
      if (!due) break;
      this.timers.delete(due[0]);
      this.time = due[1].at;
      due[1].fn();
    }
    this.time = end;
  }
}
