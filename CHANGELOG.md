# Changelog

What changed for people who run or use LocalAction. Each version's section becomes its GitHub
release notes (see [CONTRIBUTING.md](CONTRIBUTING.md), Releasing).

## 0.2.0

LocalAction is rewritten: one Go binary now owns the SQLite database, serves the web app, and is the
command-line client.

### Breaking changes

- **No upgrade path from 0.1.0** — this version does not read or import 0.1.0 databases or browser
  data. Keep your 0.1.0 install and its `data-prod.db` until you have moved what you need by hand.
- **New way to run it** — `localaction serve` replaces `bun run prod`. It listens on
  `127.0.0.1:7380` (was port 7373), and `--addr HOST:PORT` replaces `--port`. Update service files,
  reverse proxies, and bookmarks.
- **An access token is required** — `localaction serve` creates one and prints a URL that carries
  it. `LOCALACTION_TOKEN` or `--token` sets your own; `LOCALACTION_SYNC_SECRET` is no longer read.
- **`bun run backup-db` is gone** — to back up, stop the server and copy `localaction.sqlite` with
  any `-wal` and `-shm` files beside it.
- **Projects and sections are gone** — use tasks with subtasks, which nest to any depth.
- **Sub-areas nest one level** — a sub-area can no longer hold sub-areas of its own.
- **One note per area or task** — notes no longer have titles, and an area no longer collects the
  notes of everything inside it.
- **Drag and drop is gone** — reorder, nest, and move rows with the keyboard, the command palette,
  or the row's actions menu.
- **Appearance settings are gone** — light and dark follow the system; there is one font, one
  density, and a fixed sidebar whose areas no longer collapse.
- **The sync log viewer is gone** — the sync badge shows pending and rejected changes instead.
- **This Week is the next seven days** — it was Monday to Sunday.
- **Quick add is `q`** — `Shift+A` now creates an area.

### New

- **Predictable sync** — the server resolves conflicts by fixed rules and lists each one under
  Conflicts, so nothing is dropped silently.
- **Undo for every change, and Trash** — `Mod+Z` undoes any edit, not only some actions, and deleted
  rows wait in Trash.
- **Saved views and queries** — filter, group, and sort by area, person, date, and status, typed as
  short codes such as `+Home @Dad !today`. The same codes work when adding a task.
- **Logbook and Show done** — completed tasks leave the other views; the Logbook lists them all.
- **People** — assign tasks and give each person a photo.
- **Area icons** — any Lucide icon, drawn in the area's colour.
- **Keyboard and touch** — a command palette, shortcuts for every action, and the same actions in a
  menu on each row.
- **Getting started tour** — an interactive walk through the basics.
- **Command line** — add, change, list, and query tasks from scripts and agents, with `--json`
  output; `localaction export` saves the whole database as JSON.
- **Container image** — `ghcr.io/nibblebot/localaction` for `linux/amd64`.
