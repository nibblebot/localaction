# Glossary

Domain vocabulary. Use these exact senses in issues, code, and reviews. Exact rules live in
[`contract.md`](./contract.md), the system shape in [`architecture.md`](./architecture.md), the UI
in [`ux.md`](./ux.md).

## Things you track

- **Area** — an ongoing container with no end state: name, colour, icon, note, position. Areas nest two
  levels deep at most and have no date, assignee, or status. Deleting an area sends its sub-areas
  and everything in them to Trash with it; restoring the area brings it all back.
- **Top-level area** — an area without a parent (`parent_id` null). It may hold sub-areas.
- **Sub-area** — an area inside a top-level area (`parent_id` names it). A sub-area holds tasks like
  any area but never holds areas; opening its parent shows the sub-area's tasks too.
- **Item** — a row of `items`: a task. Items form one tree.
- **Task** — the unit of action. It sits under another task, to any depth, or loose as a root in an
  area or the Inbox.
- **Root task** — a task with no parent. Roots carry the area (`area_id`, none = Inbox); descendants
  inherit their root's area. Only roots move between areas.
- **Person** — an assignee label, not a login. An item has at most one assignee.
- **Avatar** — how a person appears next to their name: their **photo** (a square the user cropped,
  stored inline on the person as `avatar`) or, without one, their initials.
- **Note** — the Markdown `body` of an area or task; one per row.
- **Status** — `open`, `backlog`, or `done`, stored on every item and never derived from children.
  `completed_at` is set exactly while an item is done. A done or backlog item hides its subtree in a
  view unless the view's filter includes that status.
- **Backlog** — the shelved status: kept, but out of the way until restored to `open`. The Backlog
  seed view lists it.
- **Logbook** — the seed view of done items, most recently completed first. Every other default view
  leaves done items out; **Show done** in a view's header brings them back in place.
- **Position** — the fractional-index key that orders siblings, compared with the id as a tie-break,
  `(position, id)` in byte order. Stored as `position` because `ORDER` is an SQL keyword.
- **Inbox** — the roots without an area, and the seed view that lists them. Quick add lands here.
- **Trash** — where soft-deleted rows wait. A row is deleted when its own `deleted_at` is set; an
  item is _in Trash_ when it, an ancestor, or its root's area is in Trash; an area is in Trash when
  it or its parent area is deleted. Rows are never removed; restore (or undo) brings them back.

## Views and actions

- **View** — a synced `views` row: scope, filter, grouping, sort. The view engine evaluates it over
  the visible rows; one outline renderer draws every view.
- **Seed view** — one of the six views the migrations ship: Inbox, Today, This Week, Backlog,
  Logbook, Trash. Editable and deletable like any other view.
- **Focused view** — the one view the main pane shows: a saved view, the unsaved focus view of an
  opened area, task, or person, or a draft; any of them can be saved as a view.
- **Query** — the text form of a view's definition, shown and edited in every view's header
  (`+Home @Dad status:open !..+6d group:date`); see `docs/ux.md` "Queries".
- **Draft** — an unsaved view produced by editing a query (or the Area / Person selects): a
  `#/…/q/<def>` route that Save writes back to the saved view it edits, or Save as view… keeps.
- **Code** — a short token naming an area (`+Home`), a person (`@Dad`), or a date (`!tomorrow`,
  `!+3d`), read the same way by queries and by the fields that add tasks.
- **Action** — a user intent from the registry in `contract.json` (`complete`, `indent`,
  `move.under`, …). The palette, keyboard shortcuts, touch menu, and CLI all offer the same actions
  and produce the same commands.
- **Undo** — sending the inverse commands of an action, computed from the state before it. The only
  safety net: nothing asks for confirmation.

## Sync

- **Command** — a write a client sends: `put`, `patch`, `move`, `delete`, or `restore`, addressed by
  table and column, numbered `(client_id, client_seq)`. Commands are the only way to write.
- **Change** — one change-log entry: an accepted command plus the after-image of every row it wrote,
  numbered by a global `seq`. Exactly one per accepted command, even a no-op.
- **Snapshot** — every synced row plus the cursor, downloaded by a new or reset client.
- **Cursor** — the highest change `seq` a client's base includes; the feed resumes after it.
- **Base** — the server's rows as a client last received them: a snapshot plus the changes since.
- **Outbox** — a browser profile's commands not yet acknowledged, kept in IndexedDB and re-applied
  over the base, so the user sees them at once. Rows they touch are **pending** and marked in the
  UI.
- **Conflict** — a state-dependent clash the server resolved by a fixed rule (an item created under
  a parent that was trashed meanwhile lands in the Inbox, for one). Each resolution is a synced
  `conflicts` row; dismissing it deletes that row.
- **Rejected command** — a command the server refused as malformed (a hard reject with an error
  code). Nothing was applied; it waits in the local rejected list until the user retries or discards
  it.
- **Schema version** — the number of the newest migration. Pushes declare it, snapshots and the feed
  announce it; a client on an older version reloads, a server on an older one stops sync.
