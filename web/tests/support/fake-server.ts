// An in-process stand-in for the sync API, handed to the engine through its `fetch` seam. It speaks
// the wire protocol (snapshot, push with dedupe, SSE feed with hello/change/reset) so transport
// behaviour — retries, liveness, auth, schema handshakes — can be driven precisely. Command
// semantics come from the client's own optimistic apply and conflict rows are not produced, so
// semantic convergence is proven against the real server instead (integration tests).
import {
  SCHEMA_VERSION,
  TABLES,
  type Change,
  type PushRequest,
  type PushResult,
  type RowChange,
  type Snapshot,
} from '../../src/contract.ts';
import { emptyTables, type Tables } from '../../src/model/tree.ts';
import type { FetchFn } from '../../src/sync/index.ts';
import { Draft, applyToDraft } from '../../src/sync/apply.ts';
import { validateCommand } from '../../src/sync/schema.ts';

export type PushFault = 'network' | number;

const encoder = new TextEncoder();

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export class FakeServer {
  token = 'secret';
  serverId = 'fake-server';
  schemaVersion = SCHEMA_VERSION;
  tables: Tables = emptyTables();
  readonly log: Change[] = [];
  /** Every request path in arrival order, e.g. `push`, `changes?after=0`. */
  readonly requests: string[] = [];
  /** Push request bodies in arrival order. */
  readonly pushes: PushRequest[] = [];
  /** Faults for upcoming pushes, consumed in order: a status code, or a dropped connection. */
  readonly pushFaults: PushFault[] = [];
  /** Push faults that apply the batch first and then fail (the response is lost). */
  applyBeforeFault = false;
  /** When false, feeds send `hello` and the backlog, then nothing — not even pings. */
  live = true;
  private readonly streams = new Set<ReadableStreamDefaultController<Uint8Array>>();
  private readonly applied = new Map<string, { seq: number; canonical: string }>();
  private clock = Date.parse('2026-12-06T09:00:00.000Z');

  get cursor(): number {
    return this.log.length;
  }

  snapshot(): Snapshot {
    return {
      server_id: this.serverId,
      schema_version: this.schemaVersion,
      cursor: this.cursor,
      tables: {
        areas: Object.values(this.tables.areas),
        items: Object.values(this.tables.items),
        people: Object.values(this.tables.people),
        views: Object.values(this.tables.views),
        conflicts: Object.values(this.tables.conflicts),
      },
    };
  }

  /** Sends `reset` on every open feed and closes it. */
  reset(reason: 'cursor_expired' | 'cursor_ahead'): void {
    for (const stream of this.streams) {
      stream.enqueue(encoder.encode(`event: reset\ndata: ${JSON.stringify({ reason })}\n\n`));
      stream.close();
    }
    this.streams.clear();
  }

  /** Closes every open feed, as a server dropping a slow subscriber does. */
  dropFeeds(): void {
    for (const stream of this.streams) stream.close();
    this.streams.clear();
  }

  get openFeeds(): number {
    return this.streams.size;
  }

  /** Applies a batch as the server would, without the HTTP layer. */
  apply(request: PushRequest): PushResult[] {
    return request.commands.map((command): PushResult => {
      const { client_seq, ...body } = command;
      const key = `${request.client_id}\u0000${client_seq}`;
      const prior = this.applied.get(key);
      const form = canonical(body);
      if (prior) {
        return prior.canonical === form
          ? { client_seq, status: 'applied', seq: prior.seq, duplicate: true }
          : {
              client_seq,
              status: 'rejected',
              error: { code: 'seq_reused', message: 'client_seq reused' },
            };
      }
      const error = validateCommand(command);
      if (error) return { client_seq, status: 'rejected', error };
      const draft = new Draft(this.tables);
      applyToDraft(draft, body, new Date((this.clock += 1000)).toISOString());
      const rows: RowChange[] = [];
      for (const table of TABLES) {
        for (const id of draft.touched[table]) {
          rows.push({ table, id, row: draft.tables[table][id] ?? null });
        }
      }
      this.tables = draft.tables;
      const change: Change = {
        seq: this.log.length + 1,
        client_id: request.client_id,
        client_seq,
        created_at: new Date(this.clock).toISOString(),
        command: body,
        rows,
      };
      this.log.push(change);
      this.applied.set(key, { seq: change.seq, canonical: form });
      const frame = encoder.encode(
        `event: change\nid: ${change.seq}\ndata: ${JSON.stringify(change)}\n\n`,
      );
      if (this.live) for (const stream of this.streams) stream.enqueue(frame);
      return { client_seq, status: 'applied', seq: change.seq, change };
    });
  }

  readonly fetch: FetchFn = async (url, init) => {
    const { pathname, search } = new URL(url);
    const path = pathname.replace(/^\/api\/v1\//, '') + search;
    this.requests.push(path);
    if (init.signal?.aborted) throw new DOMException('aborted', 'AbortError');
    if (new Headers(init.headers).get('authorization') !== `Bearer ${this.token}`) {
      return json({ error: { code: 'unauthorized', message: 'bad token' } }, 401);
    }
    if (path === 'snapshot') return json(this.snapshot());
    if (path === 'push') {
      const request = JSON.parse(init.body as string) as PushRequest;
      this.pushes.push(request);
      const fault = this.pushFaults.shift();
      if (fault !== undefined && !this.applyBeforeFault) return this.fault(fault);
      const results = this.apply(request);
      if (fault !== undefined) return this.fault(fault);
      return json({ schema_version: this.schemaVersion, results });
    }
    if (path.startsWith('changes?after=')) {
      return this.feed(Number(path.slice('changes?after='.length)), init.signal ?? undefined);
    }
    return json({ error: { code: 'not_found', message: path } }, 404);
  };

  private fault(fault: PushFault): Response {
    if (fault === 'network') throw new TypeError('fetch failed');
    return json({ error: { code: 'internal', message: 'injected' } }, fault);
  }

  private feed(after: number, signal: AbortSignal | undefined): Response {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start: (c) => {
        controller = c;
      },
      cancel: () => {
        this.streams.delete(controller);
      },
    });
    const hello = {
      server_id: this.serverId,
      schema_version: this.schemaVersion,
      cursor: this.cursor,
    };
    controller.enqueue(encoder.encode(`event: hello\ndata: ${JSON.stringify(hello)}\n\n`));
    if (after > this.cursor) {
      controller.enqueue(encoder.encode(`event: reset\ndata: {"reason":"cursor_ahead"}\n\n`));
      controller.close();
      return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
    }
    for (const change of this.log.slice(after)) {
      controller.enqueue(
        encoder.encode(`event: change\nid: ${change.seq}\ndata: ${JSON.stringify(change)}\n\n`),
      );
    }
    this.streams.add(controller);
    signal?.addEventListener('abort', () => {
      if (!this.streams.delete(controller)) return;
      controller.error(new DOMException('aborted', 'AbortError'));
    });
    return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
  }
}
