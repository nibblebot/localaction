# Contributing

Thanks for contributing!

## Prerequisites

- [Go](https://go.dev/) 1.27, pinned in `mise.toml`. With [mise](https://mise.jdx.dev/), run
  `mise trust && mise install` once per checkout or worktree.
- [Bun](https://bun.sh/) — package manager, test runner, and script runtime for `web/`.

End-to-end tests download Playwright's headless chromium on first use.

## Setup

```sh
make build                     # web client, then bin/localaction with it embedded
bin/localaction serve --addr 127.0.0.1:0 --db /tmp/localaction-dev/dev.sqlite --token dev
```

`serve` prints `listening <URL>` and `open <URL>#token=dev`; open the second. Use a throwaway `--db`
while developing so experiments never touch your real data in `~/.local/share/localaction/`.

To work on the UI with hot reload, keep that server running and start Vite against it from `web/`,
using the port the server's `listening` line names and a free port of your choice for Vite:

```sh
cd web
LOCALACTION_SERVER=http://127.0.0.1:<server port> bun run dev --port <free port> --strictPort
```

Vite proxies `/api` to the server; open `http://localhost:<vite port>/#token=dev`.

The repo root holds the Go module; `web/` is a separate Bun package (SolidJS 2, Vite 8, TypeScript
7). Run web tooling from `web/` (`bun run dev --port <free port> --strictPort`, `bun run test`, …);
`make` targets install its dependencies for you.

## Code checks and formatting

- Go: `gofmt`, `go vet`, `go test`. Pure-Go dependencies only (no cgo), stdlib `net/http`.
- `web/`: TypeScript 7's native checker with `strict` and `noUncheckedIndexedAccess`
  (`bun run typecheck` covers `web/src/`, `web/tests/`, and `web/e2e/`); `bun run test` runs
  `bun test` with the browser export condition (a bare `bun test` would load Solid's server build).
- `bun run lint` runs Oxlint, including curated JSX accessibility correctness and keyboard checks.
  Give controls accessible names, prefer native controls, and preserve meaningful focus and keyboard
  behaviour; do not satisfy checks with fake key handlers or suppressions. This is not an all-rules
  accessibility policy or type-aware lint.
- Oxfmt formats `web/` and the root Markdown (`*.md`, `docs/`): 100 columns, single-quoted code, no
  import or package-field sorting, Markdown prose wrapped at 100 columns. `make fmt` formats
  everything (Go included).
- Area icons come from the pinned `lucide-static` package (`web/` devDependency). After changing its
  version, run `cd web && bun run generate:lucide && bun run format`; the generator updates
  `contract.json`, `web/public/lucide.svg` (with its license notice), and the picker search
  keywords.
- `.editorconfig` sets UTF-8, LF, two-space indentation (tabs for Go, `go.mod`, and the `Makefile`),
  final newlines, and trimmed trailing whitespace; Markdown keeps trailing spaces used for hard line
  breaks.

## Verifying your changes

Run these in order before opening a PR (see AGENTS.md, Verification order):

1. `make gate` — Go format, vet, and tests; web typecheck, lint, format, tests, and build; Markdown
   format.
2. `make e2e` (or `cd web && bun run test:e2e`) — Playwright journeys, when UI behaviour changed.

This repo installs no Git hooks; run the list above manually before pushing.

## Changing the contract

[`docs/contract.md`](docs/contract.md) is the interface between the server, the CLI, and the web
client. A change to the schema, commands, sync protocol, conflict rules, views, actions, or CLI
grammar updates it together with `internal/contract/contract.json` and a new migration in
`internal/store/migrations/` (released migrations are never edited).

## Releasing

A change that users notice adds a line to [`CHANGELOG.md`](CHANGELOG.md) under `## Unreleased` (add
the heading above the newest version if it is missing). Write what changed for them, not how; put
anything that needs action when upgrading under `### Breaking changes`.

To release (the `release-notes` agent skill in `.agents/skills/` drafts steps 1 and 2 for review):

1. Pick the version: while on 0.x, a minor bump for breaking changes, features, or a new migration,
   a patch bump for fixes.
2. Rename `## Unreleased` to `## X.Y.Z` and edit the section into release notes. Preview them with
   `scripts/release-notes.sh X.Y.Z`, then commit.
3. Run `make release VERSION=X.Y.Z` on a clean `main`. It runs `make gate` and `make e2e`, tags the
   commit `vX.Y.Z`, and pushes `main` and the tag to `origin` and `github` without asking again. If
   a push fails, run it again. It then waits for the GitHub workflow below and fails, with the
   commands to recover, if no run starts or the run fails. It needs the
   [GitHub CLI](https://cli.github.com/), logged in.

On GitHub the tag starts `.github/workflows/release.yml`, which runs `make gate`, pushes
`ghcr.io/nibblebot/localaction:X.Y.Z` and `:latest` (`linux/amd64`), and creates the GitHub release
from the changelog section. A tag without a section fails before anything is published. A released
migration is never edited, so the tag also freezes `internal/store/migrations/`.

## Reporting issues

Open a GitHub issue with repro steps and expected vs. actual behaviour.
