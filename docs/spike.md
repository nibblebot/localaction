# Spike: optimistic apply and reconcile

Phase 1 of the rewrite plan. The throwaway code lived in `spike/` and was deleted at cutover; this
note is what survives.

## What was built

- `spike/server/` — Go module `localaction-spike`: stdlib `net/http`, `modernc.org/sqlite` (WAL,
  foreign keys). Tables `items`, `changes` (seq, client_id, client_seq, canonical command, row
  after-images; unique on `(client_id, client_seq)`) and `conflicts` (change_seq, client_id,
  item_id, rule, command, original values). Bearer token on every route.
  - `POST /commands` —
    `{client_id, commands: [{client_seq, op, table, id, values | parent_id, position}]}` → one
    result per command, positional: `applied {seq, conflicts?}`, `duplicate {seq, conflicts?}`, or
    `rejected {error}`.
  - `GET /changes?after=N` — SSE: backlog after N, then live. The handler subscribes before reading
    the backlog and skips overlap by seq, so there is no gap. A subscriber 256 events behind is
    dropped; `: ping` every 15 s.
  - `GET /snapshot` — all items and conflicts plus the cursor, read under the writer lock (Phase 3
    should use one read transaction instead).
- `spike/client/` — headless TypeScript engine: base rows (snapshot + feed), an outbox, visible
  state = base with every pending command re-applied, push with backoff, SSE read through `fetch`
  streaming with an `Authorization` header, a rejected list with retry and discard, and
  `setOnline(false)` that aborts the stream and any in-flight push.
- Conflict rules implemented: a put or move under a parent that is (or has an ancestor) in Trash
  lands as an Inbox root; a missing parent does the same; a move that would create a cycle is a
  no-op; a patch, move or delete of an unknown id is a no-op. Each writes a `conflicts` row that
  ships in the same change as the item row. Edits to trashed items apply.

## Results

`cd spike/client && bun test` builds the server into a temp dir, starts it on `127.0.0.1:0` with a
throwaway database under `os.tmpdir()`, and runs 8 tests (76 assertions, about 1.5 s with a warm Go
build cache; 10 consecutive runs passed). It stops only the process it spawned; the server also
exits when its stdin closes (checked with `kill -9` on a running `bun test`). `go vet` and `go test`
pass in `spike/server`.

1. **Offline edits converge.** Two clients edit offline: the same field of one item, disjoint fields
   of it, creates, a move, and a delete racing an edit. After reconnecting both equal the server
   snapshot row for row. The same field takes the later command in server order; disjoint fields
   both survive, because `patch` carries only the columns it sets; the trashed item keeps the edit
   and stays in Trash.
2. **Trashed parent.** A trashes P while B, offline, creates T under P (and sees it there). After
   reconnect T is an Inbox root on both clients, and both hold the `parent_in_trash` conflict row
   with `original = {"parent_id": P}`.
3. **Hard reject.** A batch `[valid, title: 42, valid]` sent as one request: the middle command
   lands in the rejected list, both neighbours apply, and the log grows by 2. A later batch
   `[unknown op, valid]` behaves the same. The server rejects every malformed shape (non-object,
   missing `client_seq` or `id`, unknown op or table, writes to `conflicts`, wrong types,
   server-owned or unknown columns) without logging it.
4. **Idempotency.** Re-posting an identical batch returns `duplicate` with the original seqs;
   `COUNT(*)` on `changes` and the snapshot stay unchanged. Reusing a `client_seq` for a different
   command is rejected.

Two more tests: a push whose response is lost is resent, answered `duplicate`, and not sent again;
and the view never shows the old value whichever of push response and feed event arrives last.
Dropping a command on push success makes both fail.

## Protocol rules the spike settled

- **When a pending command leaves the outbox.** On `rejected`, at once, into the rejected list. On
  `applied` or `duplicate`, only once base contains its change: when the feed delivers the event
  carrying this `(client_id, client_seq)`, or when the cursor reaches the returned seq (this covers
  a snapshot that skips past it). Dropping on push success alone makes the view flicker back to the
  old value until the feed arrives. This handles the push response and the SSE event arriving in
  either order. A network error, abort or 5xx is ambiguous: keep the command and resend.
- **Every accepted command logs exactly one change**, even a no-op (cycle, already deleted, missing
  target), so the client can always retire it from the feed.
- **Duplicates** return `duplicate` with the original seq and conflict rules, not the rows (those
  come from the feed or snapshot), matched by comparing canonical command JSON.
- **Rejects are not logged**, so a resent reject is validated again. Validation must therefore be a
  pure function of the command (shape, types, known columns), never of database state, or a resend
  could apply a command that was rejected the first time.
- **Batches** are not atomic. Each command runs in its own transaction, in order; a reject does not
  stop the batch. An internal error stops it with HTTP 500 and the client resends the whole batch,
  whose applied prefix comes back as `duplicate`. The client coalesces commands queued in the same
  tick into one batch, at most 100; the server accepts up to 500.
- **Timestamps** are server-owned (`created_at`, `updated_at`, `deleted_at`); client values are
  rejected. Optimistic rows use the client clock until the server's row replaces them.
- **Ids** are client-generated (UUIDv7 in the tests), so a child created offline can reference a
  parent created offline. The server accepts any 1–128-byte string; a `put` of an existing id
  updates the given columns.
- **Auth failure** is not a rejected command: a 401 stops sync and keeps the outbox.

## What the plan did not anticipate

1. **More conflict rules.** _Parent missing_ (its create was rejected) and _target missing_ (a
   patch, move or delete of an id the server never saw) need rows in the table. The plan says a move
   under a trashed parent is a no-op, but this spike, as assigned, sends it to Inbox. The contract
   must pick one.
2. **A `restore` op.** Undo of delete cannot be written as put/patch/move/delete while `deleted_at`
   is server-owned.
3. **Client-side schema.** Optimistic creates need each table's columns and defaults. "No client
   migration" still needs a schema description sent to the client, e.g. in the snapshot.
4. **Removed versus unknown columns.** Dropping a removed column as a conflict needs the server to
   know historical column names from migration metadata. Without that it looks the same as a
   malformed command, and the spike rejects it.
5. **Cursor validity.** The snapshot and feed need a database or epoch id so a client whose cursor
   is ahead (server restored) bootstraps again. A trimmed log needs an explicit "cursor too old,
   take a snapshot" response, such as 410.
6. **Client identity persistence.** `client_id`, the next `client_seq` and the outbox must be
   persisted atomically. New storage gets a new `client_id`; a reset counter under an old id
   collides with logged seqs.
7. **Issued-at time.** An item created offline gets the sync time as `created_at`. Commands should
   carry the client's issue time for the server to accept or clamp, or the contract accepts that.
8. **Sort keys.** `position` is a raw client key. A CLI "move after X" either needs the same
   fractional-key algorithm in Go and TypeScript, or commands should carry relative intent (before
   or after an id) for the server to resolve.
9. **Feed liveness and backpressure.** Slow subscribers get dropped and must resume from their
   cursor. The client needs a read timeout tied to the heartbeat to notice a dead stream; the spike
   client has none.
10. **Brief masking.** Re-applying a pending command over newer base rows hides another device's
    newer edit to the same field until the own command is retired. The window is short and
    self-healing, but the UI should mark rows with pending changes.

## Go / no-go

**Go.** Commands up, after-image rows down, idempotency on `(client_id, client_seq)`, and a
re-applied outbox converged in every scenario with little code: about 900 lines of Go and 400 of
TypeScript, excluding tests. Conflicts ship as ordinary rows, and SSE over `fetch` with a bearer
header works. Nothing found needs a different architecture. The items above are contract decisions
for Phase 2, chiefly the outbox retirement rule, stateless validation, the extra conflict rules,
`restore`, the client-side schema description, and the cursor epoch.
