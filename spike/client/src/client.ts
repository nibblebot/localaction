import { applyCommand, cloneTables, tableOf, type Tables } from './apply.ts';
import {
  readSse,
  type ChangeEvent,
  type Command,
  type CommandBody,
  type Result,
  type Row,
  type Snapshot,
} from './protocol.ts';

const MAX_BATCH = 100;
const backoff = (attempt: number): number => Math.min(2000, 50 * 2 ** attempt);

/** A queued command. `ackSeq` is set once the server accepted it, until the feed carries it. */
type Pending = { command: Command; issuedAt: string; ackSeq?: number };

export type Rejected = { command: Command; error: string };

export type SyncClientOptions = {
  baseUrl: string;
  token: string;
  clientId?: string;
  fetch?: typeof fetch;
  now?: () => string;
};

/**
 * Headless sync engine. Base state holds server rows only (snapshot + feed); the visible state is
 * base with every pending command re-applied on top, recomputed whenever either changes.
 */
export class SyncClient {
  readonly clientId: string;
  /** Seq of the last change folded into base; undefined until a snapshot is loaded. */
  cursor: number | undefined;
  rejected: Rejected[] = [];
  authFailed = false;
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => string;
  private base: Tables = new Map();
  private outbox: Pending[] = [];
  private nextSeq = 1;
  private online = false;
  private gen = 0;
  private pushing = false;
  private pushAbort: AbortController | undefined;
  private streamAbort: AbortController | undefined;
  private view: Tables | undefined;
  private readonly listeners = new Set<() => void>();

  constructor(options: SyncClientOptions) {
    this.baseUrl = options.baseUrl;
    this.token = options.token;
    this.clientId = options.clientId ?? crypto.randomUUID();
    this.fetchImpl = options.fetch ?? fetch;
    this.now = options.now ?? (() => new Date().toISOString());
  }

  // Writes: optimistic, queued, pushed when online.

  put(table: string, id: string, values: Record<string, unknown>): Command {
    return this.enqueue({ op: 'put', table, id, values });
  }

  patch(table: string, id: string, values: Record<string, unknown>): Command {
    return this.enqueue({ op: 'patch', table, id, values });
  }

  move(table: string, id: string, parentId: string | null, position?: string): Command {
    return this.enqueue({
      op: 'move',
      table,
      id,
      parent_id: parentId,
      ...(position === undefined ? {} : { position }),
    });
  }

  delete(table: string, id: string): Command {
    return this.enqueue({ op: 'delete', table, id });
  }

  /** Queues a command as given; validation is the server's job. */
  enqueue(body: CommandBody): Command {
    const command: Command = { ...body, client_seq: this.nextSeq++ };
    this.outbox.push({ command, issuedAt: this.now() });
    this.changed();
    this.schedulePush();
    return command;
  }

  discardRejected(clientSeq: number): void {
    this.rejected = this.rejected.filter((r) => r.command.client_seq !== clientSeq);
    this.changed();
  }

  /** Re-queues a rejected command under a fresh client_seq (its old seq was never logged). */
  retryRejected(clientSeq: number): Command | undefined {
    const entry = this.rejected.find((r) => r.command.client_seq === clientSeq);
    if (!entry) return undefined;
    this.discardRejected(clientSeq);
    const { client_seq: _, ...body } = entry.command;
    return this.enqueue(body);
  }

  // Reads: visible state.

  rows(table: string): Row[] {
    const rows = [...(this.visible().get(table)?.values() ?? [])];
    return rows.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  get(table: string, id: string): Row | undefined {
    return this.visible().get(table)?.get(id);
  }

  get pending(): number {
    return this.outbox.length;
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  // Connectivity. Offline stops pushing and drops the stream; online resumes from the cursor.

  setOnline(online: boolean): void {
    if (online === this.online) return;
    this.online = online;
    this.gen++;
    if (online) {
      void this.streamLoop(this.gen);
      this.schedulePush();
    } else {
      this.streamAbort?.abort();
      this.pushAbort?.abort();
    }
  }

  private schedulePush(): void {
    // A microtask coalesces commands queued in the same tick into one batch.
    if (this.online) queueMicrotask(() => void this.pushLoop());
  }

  private async pushLoop(): Promise<void> {
    if (this.pushing) return;
    this.pushing = true;
    try {
      for (let attempt = 0; this.online;) {
        const batch = this.outbox.filter((p) => p.ackSeq === undefined).slice(0, MAX_BATCH);
        if (batch.length === 0) return;
        const abort = new AbortController();
        this.pushAbort = abort;
        let results: Result[];
        try {
          const res = await this.request('/commands', {
            method: 'POST',
            body: JSON.stringify({
              client_id: this.clientId,
              commands: batch.map((p) => p.command),
            }),
            signal: abort.signal,
          });
          if (!res.ok) throw new Error(`push: HTTP ${res.status}`);
          ({ results } = (await res.json()) as { results: Result[] });
        } catch {
          // Ambiguous: the server may have applied part of the batch. Resending is safe because
          // commands are idempotent on (client_id, client_seq).
          await Bun.sleep(backoff(attempt++));
          continue;
        }
        attempt = 0;
        batch.forEach((p, i) => {
          const result = results[i];
          if (result) this.settle(p, result);
        });
        this.changed();
      }
    } finally {
      this.pushing = false;
    }
  }

  private settle(p: Pending, result: Result): void {
    if (!this.outbox.includes(p)) return; // the feed already retired it
    if (result.status === 'rejected') {
      this.outbox = this.outbox.filter((x) => x !== p);
      this.rejected.push({ command: p.command, error: result.error ?? 'rejected' });
    } else if (result.seq !== undefined) {
      // Applied or duplicate: keep it visible until base contains its change, or the view would
      // flicker back to the old value between this response and the feed event.
      p.ackSeq = result.seq;
      this.retire();
    }
  }

  private async streamLoop(gen: number): Promise<void> {
    for (let attempt = 0; this.gen === gen;) {
      const abort = new AbortController();
      this.streamAbort = abort;
      try {
        if (this.cursor === undefined) await this.bootstrap(abort.signal);
        const res = await this.request(`/changes?after=${this.cursor}`, { signal: abort.signal });
        if (!res.ok || !res.body) throw new Error(`feed: HTTP ${res.status}`);
        attempt = 0;
        for await (const ev of readSse(res.body)) {
          if (ev.event === 'change') this.applyChange(JSON.parse(ev.data) as ChangeEvent);
        }
      } catch {
        // Offline, aborted, or dropped by the server: reconnect from the cursor.
      }
      if (this.gen === gen) await Bun.sleep(backoff(attempt++));
    }
  }

  private async bootstrap(signal: AbortSignal): Promise<void> {
    const res = await this.request('/snapshot', { signal });
    if (!res.ok) throw new Error(`snapshot: HTTP ${res.status}`);
    const snapshot = (await res.json()) as Snapshot;
    this.base = new Map(
      Object.entries(snapshot.tables).map(([table, rows]) => [
        table,
        new Map(rows.map((r) => [r.id, r])),
      ]),
    );
    this.cursor = snapshot.cursor;
    this.retire();
    this.changed();
  }

  private applyChange(ev: ChangeEvent): void {
    if (this.cursor !== undefined && ev.seq <= this.cursor) return;
    for (const { table, row } of ev.rows) tableOf(this.base, table).set(row.id, row);
    this.cursor = ev.seq;
    if (ev.client_id === this.clientId) {
      this.outbox = this.outbox.filter((p) => p.command.client_seq !== ev.client_seq);
    }
    this.retire();
    this.changed();
  }

  /** Drops accepted commands whose change base already contains. */
  private retire(): void {
    const cursor = this.cursor;
    if (cursor === undefined) return;
    this.outbox = this.outbox.filter((p) => p.ackSeq === undefined || p.ackSeq > cursor);
  }

  private visible(): Tables {
    if (this.view === undefined) {
      const view = cloneTables(this.base);
      for (const p of this.outbox) applyCommand(view, p.command, p.issuedAt);
      this.view = view;
    }
    return this.view;
  }

  private changed(): void {
    this.view = undefined;
    for (const listener of this.listeners) listener();
  }

  private async request(path: string, init: RequestInit): Promise<Response> {
    const headers: Record<string, string> = { authorization: `Bearer ${this.token}` };
    if (init.body !== undefined) headers['content-type'] = 'application/json';
    const res = await this.fetchImpl(this.baseUrl + path, { ...init, headers });
    if (res.status === 401) {
      // Bad auth is a hard stop, not a rejected command: the outbox waits for a valid token.
      this.authFailed = true;
      this.setOnline(false);
    }
    return res;
  }
}
