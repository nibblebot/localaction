# Architecture

How LocalAction fits together: the server, the change log, sync, the client engine, views, and the
PWA. [`contract.md`](./contract.md) is normative for every interface named here (schema, commands,
protocol, conflict rules, views, actions, undo, CLI) and is not repeated; this page explains where
each part lives and why it is shaped that way. The UI is described in [`ux.md`](./ux.md), vocabulary
in [`glossary.md`](./glossary.md).

## At a glance

```mermaid
flowchart LR
  subgraph Browser["Browser (installable PWA)"]
    UI["Solid UI<br/>outline, palette, menus"]
    Views["view engine<br/>web/src/views"]
    Actions["action layer + undo<br/>web/src/actions"]
    Engine["sync engine<br/>web/src/sync"]
    IDB[("IndexedDB<br/>cache, outbox")]
    SW["service worker<br/>app shell"]
    UI --> Views
    UI --> Actions
    Views --> Engine
    Actions -- commands --> Engine
    Engine <--> IDB
  end
  subgraph Server["localaction serve"]
    API["HTTP API /api/v1"]
    Cmd["command engine<br/>internal/command"]
    Hub["SSE hub"]
    DB[("SQLite<br/>tables + change log")]
    Static["embedded web/dist"]
    API --> Cmd --> DB
    Cmd -- committed changes --> Hub
  end
  CLI["localaction CLI"] -- HTTP --> API
  Engine -- "push commands" --> API
  Hub -- "SSE row changes" --> Engine
  SW -. assets .- Static
```

Tables are the truth. Clients never write rows: they send **commands** (`put`, `patch`, `move`,
`delete`, `restore`) addressed by table and column name, the server validates and applies them,
records one entry per accepted command in a change log, and streams the resulting row after-images
to every client, which applies them blindly. Every state-dependent disagreement is settled on the
server by a fixed conflict rule and recorded as an ordinary synced row.

## Server

One binary, `localaction` (`cmd/localaction`), runs the server with `serve` and is the CLI
otherwise. `serve` resolves the database path and token (contract §6), opens the store, and serves
until SIGINT/SIGTERM, then shuts down gracefully, closing open change streams.

- **Store** (`internal/store`) — one SQLite file in WAL mode with foreign keys on every connection
  and `STRICT` tables. Migrations are embedded (`migrations/NNNN_slug.sql`) and applied at startup,
  each in one transaction; `PRAGMA user_version` is the schema version and the migration headers
  carry rename aliases for stale clients. A random `server_id` written to `meta` on first start
  tells clients when the database was replaced.
- **Connections** — a single writer connection with `IMMEDIATE` transactions, serialized by
  `Store.Write`; a read-only pool for snapshots and the change feed, each read in one transaction so
  it sees one consistent state; and a separate read-only pool with an authorizer for user SQL from
  `query`, so no statement there can write.
- **HTTP** (`internal/server`) — the `/api/v1/` routes of contract §5 behind one bearer token
  compared in constant time (`health` is open), and the embedded web client for every other path:
  real files from `web/dist`, `index.html` for anything else so the client routes itself. Hashed
  `/assets/*` files are cached as immutable; everything else revalidates. A binary built with
  `-tags noassets` serves a "web assets not built" page instead.
- **Contract data** (`internal/contract`) — `contract.json` holds the schema version, area colours
  and the canonical Lucide area-icon set, conflict rule ids, error codes, and the action registry.
  The server and CLI read it through typed Go accessors; the web client imports the same file
  (`web/src/contract.ts`). A test pins its schema version to the newest migration. The icon list,
  the `/lucide.svg` sprite, and the picker's search tags are generated together from the pinned
  `lucide-static` package by `web/scripts/generate-lucide.ts`, so server validation and the picker
  cannot drift.

## Commands and the change log

A push is a batch of commands from one `client_id`, each with a `client_seq` (`internal/command`).

1. **Envelope** — a malformed request fails as a whole (`400`, `413`).
2. **Validation** — each command is checked against its op, table, and column rules. Validation is a
   pure function of the command and the schema, never of row state: rejects are not logged, so a
   resent command must get the same verdict. A failed check is a **hard reject** with an error code;
   the rest of the batch continues.
3. **Apply** — each accepted command runs in its own transaction that writes the rows, any
   `conflicts` rows, and exactly one `changes` row holding the command and the full after-image of
   every row it wrote — even when the command resolves to a no-op, so a client can always retire it
   from the feed.
4. **Publish** — after the commit, still under the writer lock, the change goes to the SSE hub, so
   subscribers see changes in `seq` order.

`(client_id, client_seq)` is unique in the log: resending a command already applied returns
`duplicate` with the original `seq`; the same pair with a different command is rejected
(`seq_reused`). Batches are not atomic, so a client resends a whole batch after any ambiguous
failure and the applied prefix comes back as duplicates.

The log is the sync feed and an audit trail, never the source of the tables. It may be trimmed from
the front (`Store.TrimChangesBefore`); a client whose cursor falls before the retained log gets a
`reset` and bootstraps again.

## Sync

- **Bootstrap** — `GET /api/v1/snapshot` reads every synced row (deleted ones included) and the
  cursor in one read transaction.
- **Feed** — `GET /api/v1/changes?after=N` streams `hello`, the backlog after `N`, then live
  changes. The handler subscribes to the hub before reading the backlog and skips what it already
  sent, so there are no gaps or repeats. Each subscriber has a bounded buffer; one that falls too
  far behind is dropped and reconnects from its cursor. Idle streams get a `: ping` every 15
  seconds. Browsers read the stream through `fetch` because `EventSource` cannot send the bearer
  header. The same endpoint without `text/event-stream` returns JSON pages (the CLI's `log`).
- **Schema evolution** — a schema change is a new migration plus a version bump. Batches declare
  their schema version; the server maps older names through the migration aliases and drops names
  that no longer exist as `unknown_table` / `unknown_column` conflicts. Clients see the server's
  version in `hello`, the snapshot, and push responses (contract §8).

## Client engine (`web/src/sync/`)

One `SyncEngine` per tab keeps three layers:

- **Base** — server rows from a snapshot, then feed changes applied in `seq` order. Cached in
  IndexedDB together with the `server_id`, `schema_version`, and cursor they came from.
- **Outbox** — commands this browser profile wrote, persisted in IndexedDB in the same transaction
  that allocates their `client_seq`, and shared by every tab.
- **Visible state** — base with every outbox command re-applied in `client_seq` order, mirrored into
  a Solid store with per-table, per-row, per-column reactivity. The UI renders only this.

The optimistic apply (`apply.ts`) mirrors the server's apply rules, and `schema.ts` mirrors its
stateless validation, so a command the server would hard-reject never shows locally. Push-response
rows never touch the base: a command leaves the outbox only when the feed delivers its
`(client_id, client_seq)`, or when its push result is `applied` at or below the base cursor, so the
view never flickers back to an old value whichever arrives first. Rejected commands move to a local
rejected list the user can retry (new `client_seq`) or discard.

Around that: pushes of at most 100 commands, resent whole after network errors, aborts, and `5xx`;
reconnects with exponential backoff (0.5 s doubling to 30 s); a feed silent for 45 s counts as dead;
a `401` halts sync and keeps the store and outbox until a new token arrives; a newer server schema
flushes the outbox, discards the cache, and reloads the app, an older one halts sync with "server
out of date". Tabs share the outbox and rejected list through IndexedDB and tell each other to
reload them over a `BroadcastChannel`. The engine requests persistent storage
(`navigator.storage.persist()`) and exposes the phase, pending count, ids of rows with pending
commands, rejected list, and persistence result for the sync badge.

## Views (`web/src/views/`)

A view is data: a `views` row with a scope, a filter, a grouping, and a sort (contract §9).
`evaluateView(def, tables, { today })` is a pure function over the visible tables: scope → filter →
status hiding → outline forest → groups → sort. Inbox, Today, This Week, Backlog, Logbook, and Trash
are seed rows from migrations `0001` and `0002`, editable like any view. Opening an area, task, or
person evaluates an unsaved focus view of the same shape (`areaFocusView`, `itemFocusView`,
`personFocusView`), which can be saved as a row; `validateViewDef` checks a definition before it is
written. One outline renderer in the UI draws every view.

## Actions and undo (`web/src/actions/`)

Every user intent is an action from the registry in `contract.json` — the same registry the CLI's
verbs and help are checked against. `applicableActions` and `checkAction` decide what a row offers,
for the palette, the shortcuts, and the touch menu alike; `planAction` turns an action into the
commands to enqueue plus their inverse. New sibling positions are fractional-index keys computed
like the server's (`fractional-indexing` here, `roci.dev/fracdex` in Go, identical output),
re-spacing neighbours when a gap has no key left.

Undo is one client-side mechanism: the inverse commands computed from the pre-action state go on an
undo stack, and undoing sends them as new commands. Delete is soft and always undoable, so nothing
asks for confirmation.

## UI (`web/src/ui/`)

The Solid app reads only the engine's reactive tables. `app.ts` holds the app state: the hash route
and the focused view it names, the one open dialog, the toast, and the single write path — every
write (an action plan from the action layer, or view and conflict commands) is enqueued on the
engine with its inverse pushed on the undo stack. Components evaluate the focused view with the view
engine and render it with one outline renderer; the palette, the keyboard map (`shortcuts.ts`), and
the row menu all list actions from the action layer's applicability checks, so the three paths never
drift. What the user sees is described in [`ux.md`](./ux.md).

## PWA (`web/src/pwa/`, `web/vite-plugin-pwa.ts`)

The build links the manifest (`web/public/manifest.webmanifest`) and icons into every page and
compiles the service worker to `dist/sw.js` with a precache list of every built file and a cache
version hashed from their contents. The worker:

- precaches the shell and takes over at once, so a new build replaces the old one without waiting
  for every tab to close;
- answers navigations from the network first and falls back to the cached `index.html`, so the app
  starts offline but never pins an old shell while the server is reachable;
- serves other same-origin GETs from the precache, else the network, and never touches `/api/` —
  offline data is the sync engine's job;
- deletes every other `localaction-*` cache on activation.

Development builds register no worker and remove any a production build left on the same origin.

## CLI (`internal/cli`, `internal/apiclient`)

The CLI is a client of the HTTP API with no database access, so every write takes the same
validation and conflict path as the browser's. It resolves id prefixes and computes positions from a
snapshot of the server's state, with the same fractional-key algorithm as the browser.
`--idempotency-key K` derives the `client_id`, the `client_seq`s, and new ids from `K`, so a re-run
applies at most once. Output, error shapes, and exit codes are contract §12.

## Testing

- **Go** — package tests open SQLite under `t.TempDir()` and serve through `httptest`; the command
  tests cover the ops, reject codes, conflict rules, and stale-client aliases; the CLI tests also
  run the built binary against a real server.
- **`web/tests/`** (`bun run test`) — the pure layers (views, actions, apply, outbox) directly, and
  the sync engine against an in-process fake server and the real Go binary built with
  `-tags noassets`, including offline-then-reconnect scenarios.
- **`web/e2e/`** (`make e2e`) — Playwright journeys against the real binary with the web client
  embedded, one server with a throwaway database per test, on desktop Chrome and Pixel 7.
