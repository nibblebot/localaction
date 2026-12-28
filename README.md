# LocalAction

**Offline-first, self-hosted task manager with multi-device sync.**

Areas with sub-areas and tasks nested to any depth, with dates, assignees, notes, and saved views;
deletes go to Trash and undo always brings them back. One Go binary owns a SQLite database, serves
the web app, and doubles as a command-line client that scripts and agents can drive.

The web app is an installable PWA that keeps working offline: every edit applies at once and waits
in a local outbox. The server applies commands in order, resolves conflicts by fixed rules (each
resolution is recorded and visible on every device, nothing is dropped silently), and streams the
resulting rows back to every browser.

```text
 Browser (Solid PWA)                 localaction serve                     Terminal or agent
┌───────────────────────────┐       ┌──────────────────────────────┐      ┌────────────────────────┐
│ outline, palette, menus   │  push │ /api/v1 (bearer token)       │ HTTP │ localaction <verb>     │
│ actions + undo            │──────►│ validate, resolve conflicts, │◄─────│ add, ls, show, set,    │
│ view engine               │       │ apply, log one change        │      │ mv, done, rm, restore, │
│ sync engine               │◄──────│ change feed (SSE), snapshot  │      │ log, query, schema,    │
│ IndexedDB: cache, outbox  │  SSE  │ SQLite: tables + change log  │      │ export                 │
│ service worker: app shell │       │ embedded web app             │      └────────────────────────┘
└───────────────────────────┘       └──────────────────────────────┘
```

Commands go up, row changes come down. How it fits together:
[docs/architecture.md](docs/architecture.md); the exact schema, protocol, conflict rules, views, and
CLI grammar: [docs/contract.md](docs/contract.md); vocabulary: [docs/glossary.md](docs/glossary.md).

## Quick start

Requires [Go](https://go.dev/) 1.27 (pinned in `mise.toml`: `mise trust && mise install`) and
[Bun](https://bun.sh/) to build the web client.

```sh
make build
bin/localaction serve
```

`serve` prints two lines:

```text
listening http://127.0.0.1:7380/
open http://127.0.0.1:7380/#token=3f9c…
```

Open the second URL; the app keeps the token and drops it from the address bar. The database and the
token live in `$XDG_DATA_HOME/localaction/` (default `~/.local/share/localaction/`:
`localaction.sqlite`, `token`). `serve` takes `--addr HOST:PORT`, `--db PATH`, and `--token T`; to
try it on a throwaway database:

```sh
bin/localaction serve --addr 127.0.0.1:0 --db /tmp/localaction-try/try.sqlite --token try
```

### With Docker

Each release publishes an image for `linux/amd64`:

```sh
docker run -d --name localaction --restart unless-stopped \
  -p 127.0.0.1:7380:7380 -v localaction:/data ghcr.io/nibblebot/localaction:latest
docker logs localaction
```

Or build it from a checkout; neither Go nor Bun is needed on the host:

```sh
docker compose up -d --build
docker compose logs localaction
```

The log holds the `open` line with the token; open `http://127.0.0.1:7380/#token=<token>`. The
database and the token live in the volume mounted at `/data`. The port is published on localhost
only (with compose, `LOCALACTION_PORT` changes it); for other devices, put a reverse proxy with
HTTPS in front.

## Using the app

Every screen is one outline: the six seed views (Inbox, Today, This Week, Backlog, Logbook, Trash),
your own saved views, and any area, task, or person opened as the focused view. Completed tasks
leave the view they were in; **Show done** under a view's query brings them back, and the Logbook
lists them all, newest first. Titles edit in place, rows nest to any depth, and every action is
reachable three ways — the command palette, a keyboard shortcut, and the row's actions menu (the
touch path). Nothing asks for confirmation: every change shows a toast with **Undo**, and deleted
rows wait in Trash.

| Keys                | Does                                                                |
| ------------------- | ------------------------------------------------------------------- |
| `Mod+K`             | Command palette: actions, go to anything, add to Inbox              |
| `q` / `n`           | Quick add to Inbox / new task in this view                          |
| `↑` / `↓`           | Move between rows                                                   |
| `Enter`             | Rename; on a row just added, starts the next row                    |
| `Tab` / `Shift+Tab` | Indent / outdent                                                    |
| `Alt+Shift+↑` / `↓` | Move up / down                                                      |
| `Space`             | Complete / reopen                                                   |
| `o` / `m`           | Open as the focused view / move to an area or item, or nest an area |
| `d` / `p` / `b`     | Date / assignee / backlog                                           |
| `Delete`            | Delete (to Trash)                                                   |
| `Mod+Z`             | Undo                                                                |
| `?`                 | All shortcuts                                                       |
| `/`                 | Edit the view's query (`+Area @Person !date text`)                  |

`Mod` is ⌘ on macOS and Ctrl elsewhere. Below 768px the navigation moves into a drawer and a bottom
bar holds Menu, Search, and Quick add. The sync badge says whether changes are synced, pending, or
offline, and holds any change the server rejected for retry or discard. Areas can carry any
[Lucide](https://lucide.dev) icon, searched by name or tag in the icon picker. The full tour:
[docs/ux.md](docs/ux.md).

## CLI

The same binary is an HTTP client of the server. It never prompts, accepts `--json` everywhere, and
takes ids as full UUIDs or unique prefixes of at least 6 characters. On the server's machine it
finds the token file of the default data directory on its own; otherwise pass
`--server URL --token T` (or `LOCALACTION_SERVER` and `LOCALACTION_TOKEN`).

```console
$ localaction add area Home --color green
created area 008d5af1-d203-4886-9053-10e2015fdfaf: Home
$ localaction add task "Paint the hallway" --area 008d5af1
created task fe080c60-2b2c-49fb-8763-31c0a8198939: Paint the hallway
$ localaction add task "Buy paint" --parent fe080c60 --date tomorrow
created task 1140f1fd-1315-416e-b2da-33dc3afd5aa6: Buy paint
$ localaction add task "Call the plumber"
created task e2f9bafe-4df4-4332-a5cd-a1ca58fb2558: Call the plumber
$ localaction done 1140f1fd
updated task 1140f1fd-1315-416e-b2da-33dc3afd5aa6: Buy paint
$ localaction ls --all
Inbox
  e2f9bafe [ ] Call the plumber
Home  008d5af1
  fe080c60 [ ] Paint the hallway
    1140f1fd [x] Buy paint  2026-12-07
$ localaction rm fe080c60 && localaction restore fe080c60
deleted task fe080c60-2b2c-49fb-8763-31c0a8198939: Paint the hallway
restored task fe080c60-2b2c-49fb-8763-31c0a8198939: Paint the hallway
$ localaction query "SELECT title, status FROM items ORDER BY created_at"
title	status
Paint the hallway	open
Buy paint	done
Call the plumber	open
```

`localaction help` lists every verb (`add`, `ls`, `show`, `set`, `mv`, `done`, `reopen`, `rm`,
`restore`, `log`, `conflict ls`, `query`, `schema`, `export`, `serve`) with flags, JSON output
shapes, and exit codes; `--idempotency-key K` makes a write safe to retry.

`localaction export > localaction.json` saves the whole database as one JSON document for other
tools: every row of every table (deleted rows included), the change log, the `cursor` (latest change
seq), `schema_version`, `server_id`, and `exported_at`.

## Development

[CONTRIBUTING.md](CONTRIBUTING.md) covers setup and checks; [AGENTS.md](AGENTS.md) holds the full
rules for commands, layout, ports, and test data.

## License

AGPL-3.0-or-later
