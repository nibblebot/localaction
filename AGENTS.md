# AGENTS.md

LocalAction is one Go binary (`cmd/localaction`, packages in `internal/`) that owns a SQLite file,
serves the HTTP API and the web client, and doubles as the CLI, plus a SolidJS client in `web/` that
the binary embeds. [`docs/contract.md`](docs/contract.md) is the interface between them.

## Rules

- **Agent port rule:** never use the default ports — `7380` (`localaction serve`, and the CLI's
  default `--server`) and `5180` (the `web/` Vite dev server) — or their URLs for any server
  invocation. Always pass an explicit, currently unused port (`--addr 127.0.0.1:<port>`, or
  `--addr 127.0.0.1:0` and read the `listening` line; `bun run dev --port <port> --strictPort`) and
  use that actual port in every URL you construct (`--server` for the CLI). Tests bind an
  OS-allocated free port (`127.0.0.1:0`, `httptest`); never hardcode one.
- **Agent process-kill rule:** never kill a process you didn't start — even an apparently orphaned
  server may be the user's live session. Pick another explicit non-default port or ask the user to
  stop it. Clean up processes you spawned when done.
- **Throwaway databases:** Go tests open SQLite under `t.TempDir()`; TS tests and manual runs use a
  unique path under the OS temp dir (`os.tmpdir()`). Every `localaction serve` an agent starts gets
  an explicit `--db <tmp>/….sqlite` and `--token`; never let a run fall through to the default data
  directory (`$XDG_DATA_HOME/localaction/`, else `~/.local/share/localaction/`).
- **Real data is NEVER wiped without an explicit user prompt gate** — no deleting or overwriting
  user SQLite files or token files, no clearing browser storage (IndexedDB, Cache Storage, service
  workers) outside throwaway browser profiles. Temp test databases and e2e profiles are exempt.
- **Contract first:** a change to the schema, commands, sync protocol, conflict rules, views,
  actions, or CLI grammar edits `docs/contract.md`, `internal/contract/contract.json`, and the
  migrations together. A released migration is never edited; add `NNNN_slug.sql` instead.
- **Writes go through commands:** the UI writes only through the action layer and the sync engine's
  `enqueue`, the CLI only through `POST /api/v1/push`. Nothing but migrations writes SQLite
  directly.

## Stack

- **Go 1.27**, pinned in `mise.toml` — run `mise trust` once per checkout or worktree so the `go`
  shim resolves. Module `github.com/nibblebot/localaction` at the repo root; `go.mod` `ignore`s
  `web/node_modules`. Pure-Go dependencies only (no cgo): SQLite via `modernc.org/sqlite`,
  fractional keys via `roci.dev/fracdex`, HTTP via stdlib `net/http`, no web frameworks.
- **`web/`** — Bun (package manager, test runner, script runtime) + SolidJS 2 (`solid-js`,
  `@solidjs/web`) + Vite 8 (`@solidjs/vite-plugin`) + TypeScript 7 native `tsc`, `bun test` (rooted
  at `web/tests/`), Playwright (`web/e2e/`), oxlint, oxfmt. It has its own `package.json`,
  `bun.lock`, `tsconfig.json`, `bunfig.toml`, `.oxlintrc.json`, and `.oxfmtrc.json`; run its tooling
  from `web/`. The repo root has no `package.json`.
- **Solid 2**, not Solid 1: read the installed `.d.ts` files rather than Solid 1 habits.
  `jsxImportSource` is `@solidjs/web`. TypeScript runs `strict` and `noUncheckedIndexedAccess`
  (narrow nullable/indexed values; assert only where an invariant proves it), `verbatimModuleSyntax`
  (`import type`), `erasableSyntaxOnly` (no enums or namespaces), with `.ts`/`.tsx` extensions in
  imports. Every Vite invocation is `bun --bun vite …` (the package scripts do this).
- Versions are bleeding-edge; generic tutorials may target older majors.

## Commands

- `make gate` — run before committing. `go-gate` (after the web build: `gofmt -l` prints nothing,
  `go vet ./...`, `go test ./...`), `web-gate` (in `web/`: `bun install --frozen-lockfile`,
  `typecheck`, `lint`, `format:check`, `test`, `build`), and `docs-gate` (oxfmt `--check` on the
  root `*.md` and `docs/`).
- `make e2e` (= `cd web && bun run test:e2e`; extra arguments pass through to Playwright, e.g.
  `bun run test:e2e e2e/offline.spec.ts`) — Playwright journeys in `web/e2e/` on a desktop and an
  Android (Pixel 7) project. Its global setup builds the web client and a binary embedding it into a
  temp dir; every test starts its own server on an OS-allocated port with a throwaway database and
  token. The script first downloads Playwright's headless chromium if the pinned version's build is
  missing; `--headed` and `--ui` need `cd web && bunx playwright install chromium`.
- `make build` — web build, then `go build -o bin/localaction ./cmd/localaction` (`bin/` is
  ignored).
- `make release VERSION=X.Y.Z` — gate, e2e, tag, and push to both remotes, which publishes a
  release; then waits for the GitHub workflow to pass. Never run it without an explicit user
  request.
- `make fmt` — `gofmt -w`, `web/`'s oxfmt, and oxfmt on the root Markdown.
- In `web/`: `bun run dev --port <free port> --strictPort`, `bun run build`, `typecheck`, `lint`,
  `format` / `format:check`, `test`, `test:e2e`. `bun run test` is `bun test --conditions=browser`;
  a bare `bun test` loads Solid's non-reactive server build, so always go through `bun run test`
  (extra arguments pass through: `bun run test tests/sync`). The sync integration tests build
  `cmd/localaction` with `-tags noassets` and start it on a free port, so they need `go` on `PATH`.
- Dev loop (UI with hot reload against a real server): build the binary (`make build`, or
  `go build -tags noassets -o bin/localaction ./cmd/localaction`), start
  `bin/localaction serve --addr 127.0.0.1:<free port A> --db <tmp>/dev.sqlite --token <t>`, then in
  `web/` run
  `LOCALACTION_SERVER=http://127.0.0.1:<port A> bun run dev --port <free port B> --strictPort`. Vite
  proxies `/api` (the SSE feed included) to the server; open `http://localhost:<port B>/#token=<t>`.
  Both ports are explicit free ports, never 7380 or 5180; stop both processes when done.
- The binary embeds `web/dist` (`web/embed.go`), so every Go target that compiles the `web` package
  runs after the web build. Builds and tests that only need the API pass `-tags noassets`
  (`web/embed_noassets.go`; `/` then shows a "web assets not built" page), e.g.
  `go test -tags noassets ./internal/...`.
- `localaction serve --addr 127.0.0.1:<free port> --db <tmp>/x.sqlite --token <t>`: stdout's first
  line is exactly `listening <base URL>` (with `--addr 127.0.0.1:0` it names the picked port;
  harnesses parse it), the second `open <base URL>#token=<token>`; logs go to stderr.
- CLI verbs (`localaction help`, contract §12) talk to a running server: pass
  `--server <base URL> --token <t>` (or `LOCALACTION_SERVER` / `LOCALACTION_TOKEN`). They never open
  the database file.

## Layout

- `cmd/localaction/` — `main`: runs `internal/cli` with the embedded web assets.
- `internal/store/` — the SQLite database: one writer connection, read-only pools, embedded
  migrations (`migrations/NNNN_*.sql`, rename aliases in their headers), schema introspection, the
  change log, snapshots, and the read-only query connection.
- `internal/command/` — command parsing and stateless validation (hard rejects), apply with the
  conflict rules, one change-log entry per accepted command.
- `internal/server/` — the `/api/v1/` HTTP API, bearer auth, the SSE fan-out hub, and the embedded
  web client with its `index.html` fallback.
- `internal/contract/` — `contract.json` (schema version, area colours, conflict rule ids, error
  codes, action registry), shared by the server, the CLI, and `web/src/contract.ts`.
- `internal/cli/` — `serve`, `version`, and the client verbs with their help text;
  `internal/apiclient/` — the HTTP client the verbs use; `internal/version/` — the build version.
- `web/src/contract.ts` — wire types and the shared registry; `web/src/model/tree.ts` — tree and
  Trash helpers; `web/src/sync/` — the sync engine; `web/src/views/` — the view engine;
  `web/src/actions/` — action planners and the undo stack (these three document their API in their
  `index.ts`); `web/src/pwa/` — the service worker and its registration (compiled by
  `web/vite-plugin-pwa.ts`).
- `web/src/ui/` — the app: `App.tsx` (token, connect form) → `Shell.tsx` (navigation, main pane,
  thumb bar, keyboard dispatcher); `app.ts` (routing, focused view, dialogs, toast, and the write
  path with undo); `router.ts` (hash routes); `shortcuts.ts` (the keyboard map); components per
  surface (`ViewPane`, `OutlineRow`, `ViewHeader`, `Palette`, `ActionMenu`, `Pickers`, `ViewEditor`,
  `SyncBadge`, `Conflicts`, …); `styles/tokens.css` (design tokens) and `styles/app.css` (shell and
  components). `docs/ux.md` describes the result.
- `web/public/` — static assets copied into the build (manifest, PWA icons, the `icons.svg` sprite,
  the generated `lucide.svg` Lucide area-icon sprite and its license, the DM Sans font); `web/dist/`
  is build output, embedded into the binary; never hand-edit it.
- `web/tests/` — `bun test` suites per module plus `support/` (fake and real servers); `web/e2e/` —
  Playwright, one spec per user journey.
- `.github/workflows/release.yml` — a pushed `vX.Y.Z` tag publishes the container image and the
  GitHub release; `scripts/release-notes.sh` extracts the notes from `CHANGELOG.md`. The process is
  in `CONTRIBUTING.md`, Releasing.
- `docs/contract.md` (normative interface), `docs/architecture.md` (system shape), `docs/ux.md` (the
  UI), `docs/glossary.md` (vocabulary), `docs/spike.md` (the prototype's findings, historical).
  Trust code for behaviour, the contract for interfaces, and the glossary for vocabulary.

## Conventions

- Commits: Conventional Commits — `type(scope): concise imperative description` (e.g.
  `feat(cli): add the log verb`); lowercase, focused scope.
- Formatting: Go code is formatted by `gofmt`. Oxfmt uses 100 columns and single-quoted code,
  without import or package-field sorting; Markdown prose wraps at 100 columns (root Markdown under
  the root `.oxfmtrc.json`, run with `web/`'s oxfmt by `make fmt` and `make gate`). Respect
  `.gitignore` and generated-output exclusions. EditorConfig uses UTF-8/LF, two spaces, final
  newlines, and trimmed trailing whitespace except in Markdown, where hard-break spaces are
  preserved; Go files, `go.mod`, and the `Makefile` use tabs.
- Pure layers: `web/src/views/`, `web/src/actions/`, and `web/src/model/` are plain TypeScript over
  the client's `Tables` (no Solid, no DOM); only the sync engine and the UI touch Solid reactivity.
  Logic worth pinning in the UI lives in pure modules too (`router.ts`, `shortcuts.ts`, `rank.ts`,
  `entries.ts`, `create.ts`), tested in `web/tests/ui/`; no DOM snapshot tests.
- UI writes go through `web/src/ui/app.ts` (`perform`, `invoke`, `commitCommands`), which sends the
  commands and pushes their inverse on the undo stack: never call `engine.enqueue` from a component,
  and never add a confirm dialog — undo is the safety net.
- Every action stays reachable three ways — palette, shortcut, and row menu — all built from the
  action layer's applicability checks. Shortcuts live only in the `SHORTCUTS` table of
  `web/src/ui/shortcuts.ts`, which the dispatcher, palette, row menu, and help sheet all read; no
  shortcut may fire while a field is being edited.
- Icons: chrome icons are hand-drawn symbols `<symbol id="<name>-icon">` in `web/public/icons.svg`,
  named in `IconName` in `web/src/ui/Icon.tsx`, and rendered `<Icon name="…" />`. Area icons are
  Lucide: `web/scripts/generate-lucide.ts` writes the canonical set into `contract.json` (`icons`,
  `enums.icon`), the `/lucide.svg` sprite, and `web/src/lucide-keywords.json` from the pinned
  `lucide-static` package; render them with `<LucideIcon name={icon} />`. Never inline an SVG. Make
  elements reachable by role and accessible name — the Playwright journeys select them that way.
- `bun test` shares one module registry across all files in a run — never `mock.module` app modules
  (registrations leak into later files). Inject fakes through option seams instead (e.g.
  `SyncEngineOptions` `fetch`, `indexedDB`, `clock`).
- Accessibility: oxlint (`web/.oxlintrc.json`) keeps the TypeScript/Oxc checks and adds curated JSX
  naming, ARIA, focusability, and keyboard rules, including input/textarea labels. Prefer native
  controls and explicit accessible names with meaningful keyboard paths; never add fake key handlers
  or suppress errors merely to satisfy lint. This is not blanket all-rules enforcement; intentional
  autofocus and valid widget roles are not prohibited.

### Mobile layout & touch

Behavioural rules; `DESIGN.md` stays normative for visual tokens.

- **Layout:** single column, 360px floor, ≤75ch measure, never horizontal scroll
  (`overflow-x: clip`). Full-height regions use `svh`/`dvh`, never `100vh`. Fixed chrome pads with
  `env(safe-area-inset-*)`. NEVER set `maximum-scale`/`user-scalable=no` — pinch-zoom is required.
- **Touch:** interactive elements ≥32px with ≥8px gaps; primary actions in the bottom thumb zone;
  `touch-action: manipulation`; immediate `:active` feedback; nothing gated behind hover; honour
  `prefers-reduced-motion` for every animation.

### Design context

`PRODUCT.md` (positioning), `DESIGN.md` (visuals, normative) — consult before UI work.

## Verification order

1. `make gate`
2. `make e2e` (or `cd web && bun run test:e2e`) — when UI behaviour changed.

This repo installs no git hooks — run the list above manually before committing.
