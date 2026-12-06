/**
 * Client sync engine (contract §5 "Client obligations", §8 schema evolution, §11 undo support).
 *
 * One {@link SyncEngine} per tab. It owns three layers:
 *
 * - **Base** — server rows: a snapshot, then feed changes applied blindly in `seq` order. Cached in
 *   IndexedDB with the `server_id`, `schema_version`, and cursor it came from.
 * - **Outbox** — commands written by this profile (shared by all tabs through IndexedDB), each with
 *   a `client_seq` allocated atomically with it. Re-applied over the base in `client_seq` order.
 * - **Visible state** — base plus outbox, mirrored into a Solid store ({@link SyncEngine.tables}) with
 *   per-row, per-column reactivity.
 *
 * Usage:
 *
 * ```ts
 * const engine = new SyncEngine({ token, onReloadRequired: () => location.reload() });
 * await engine.ready; // cached base + outbox are visible from here, online or not
 * const id = crypto.randomUUID();
 * void engine.enqueue({ op: 'put', table: 'items', id, values: { kind: 'task', title: 'Paint' } });
 * engine.tables.items[id]?.title; // 'Paint' (after Solid's flush); synced in the background
 * engine.status.phase; // 'connecting' | 'live' | 'offline' | 'unauthorized' | 'server_outdated'
 * ```
 *
 * Writes go through {@link SyncEngine.enqueue} only; the engine never validates on the UI's behalf
 * beyond skipping, in the optimistic apply, a command the server would hard-reject. A command the
 * server rejects lands in `status.rejected`; {@link SyncEngine.retry} re-queues it under a new
 * `client_seq` and {@link SyncEngine.discard} drops it.
 *
 * Acknowledgement (§5): an outbox command leaves when the feed delivers a change carrying its
 * `(client_id, client_seq)`, or when its push result says `applied` with a `seq` at or below the
 * base cursor. Push-response rows never touch the base. Network failures, aborts, and 5xx resend
 * the whole batch (at most 100 commands) with the original `client_seq`s.
 *
 * Connection: snapshot bootstrap when there is no cache, the cache is from another server, or the
 * feed sends `reset`; then the SSE feed over `fetch` streaming with the bearer header, resumed from
 * the cursor with exponential backoff; a feed silent for 45 s is aborted and reconnected. A 401
 * halts sync (`unauthorized`) and keeps store and outbox until {@link SyncEngine.setToken}. A
 * server schema newer than the build flushes the outbox, discards the cache, calls
 * `onReloadRequired`, and re-snapshots; an older one halts sync (`server_outdated`), keeping the
 * outbox.
 *
 * Multi-tab: every tab keeps its own feed and base; outbox and rejected list live in IndexedDB and
 * a `BroadcastChannel` tells other tabs to reload them. Any tab may push any command; the server's
 * dedupe on `(client_id, client_seq)` makes double pushes harmless.
 *
 * Pure helpers for the UI: {@link applyCommand} (what a command does to given tables, e.g. to read
 * the pre-action state for undo, §11), {@link appendPosition} and {@link keyBetween} (positions,
 * §1), and {@link validateCommand} (the server's stateless reject rules, §3).
 *
 * @module
 */
export {
  SyncEngine,
  type Clock,
  type FetchFn,
  type SyncEngineOptions,
  type SyncPhase,
  type SyncStatus,
} from './engine.ts';
export type { OutboxEntry, RejectedEntry } from './outbox.ts';
export { appendPosition, applyCommand, keyBetween, type PositionedTable } from './apply.ts';
export { validateCommand } from './schema.ts';
