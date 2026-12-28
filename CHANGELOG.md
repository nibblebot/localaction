# Changelog

What changed for people who run or use LocalAction. Each version's section becomes its GitHub
release notes (see [CONTRIBUTING.md](CONTRIBUTING.md), Releasing).

## 0.2.0

LocalAction is rewritten: one Go binary now owns the SQLite database, serves the web app, and is the
command-line client.

### Breaking changes

- **No upgrade path from 0.1.0.** This version does not read or import 0.1.0 databases or browser
  data. Keep your 0.1.0 install until you have moved what you need by hand.
- **Projects and sections are gone.** Areas (with one level of sub-areas) hold tasks, and tasks nest
  to any depth.
- **An access token is required.** `localaction serve` creates one and prints a URL that carries it.
- **Drag and drop is gone.** Reorder, nest, and move rows with the keyboard, the command palette, or
  the row's actions menu.
- **Appearance settings are gone.** Light and dark follow the system; there is one font and one
  density.
- **The sync log viewer is gone.** The sync badge shows pending and rejected changes instead.

### New

- **Offline web app** — installable, keeps working without a network, and syncs its waiting changes
  when it reconnects.
- **Predictable sync** — the server resolves conflicts by fixed rules and lists each one under
  Conflicts, so nothing is dropped silently.
- **Undo and Trash** — every change can be undone, and deleted rows wait in Trash.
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
