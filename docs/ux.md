# UX

The web app as built in `web/src/ui/`: shell, routes, the outline, the keyboard map, the palette,
the row menu, undo, sync, conflicts, Trash, and onboarding. Rules behind it live in
[`contract.md`](./contract.md) (views §9, actions §10, undo §11), the system shape in
[`architecture.md`](./architecture.md), vocabulary in [`glossary.md`](./glossary.md), and visuals in
[`DESIGN.md`](../DESIGN.md).

## Connecting

`localaction serve` prints a URL with a `#token=` fragment. The app reads the token once, stores it
in `localStorage`, and strips it from the address. Without a token, or once the server answers
`401`, the app shows the connect form ("Connect to LocalAction") with a password field for the
token. Local data and unsynced changes stay on the device while it is shown.

## Shell

- **Wide screens (768px and up)** — a sidebar with the navigation and the main pane beside it.
- **Narrow screens (below 768px)** — a top bar with the app name and the sync badge, the main pane,
  and a bottom thumb bar with **Menu** (the navigation as a drawer), **Search** (the palette), and
  **Quick add**. The drawer is a modal dialog: Escape or a click on the backdrop closes it, focus
  stays inside while it is open, and following a link closes it.

The navigation lists, top to bottom:

- **Search…** (wide screens only) — opens the palette and shows its shortcut.
- **Views** — saved views by position, each with its live count, then **New view**.
- **Areas** — colour dot, name, and open-item count; **+** creates an area.
- **People** — by name, with the count of their open and backlog items; **+** creates a person.
- **Conflicts** — with the count of undismissed conflicts.
- A footer with the sync badge and buttons for the Getting started sheet and the keyboard shortcut
  sheet.

Counts include nested rows. Done rows count only in views whose filter asks for `done`; Trash counts
every row.

Every modal surface (palette, pickers, row menus, editors, the drawer) is a native modal `<dialog>`:
the page behind it is inert, Escape or the backdrop closes it, and focus returns to where it was —
or to a neighbouring row if that row left the view. On narrow screens pickers, editors, and row
menus open as bottom sheets.

## Routes

The main pane shows one focused view, named by the location hash:

| Hash             | Shows                                                                           |
| ---------------- | ------------------------------------------------------------------------------- |
| `#/v/<viewId>`   | A saved view (the seed views are `inbox`, `today`, `week`, `backlog`, `trash`). |
| `#/a/<areaId>`   | An area as an unsaved focus view.                                               |
| `#/i/<itemId>`   | A project or task as an unsaved focus view (its subtree).                       |
| `#/p/<personId>` | A person's open and backlog items.                                              |
| `#/conflicts`    | The conflicts list.                                                             |

Any other hash is replaced with `#/v/inbox`. A route whose row is not on the device (deleted view,
unknown id, not synced yet) shows "Not found" with a link to Inbox. Back, forward, and deep links
work through the hash.

## The focused view

One renderer draws every view: a header, the view engine's groups, and an add field.

**Header.**

- A saved view shows its name and **Edit view**.
- An **area** shows the "Area" eyebrow, its colour button, an editable name, **Save as view**, the
  actions menu button, and its note.
- A **project or task** shows a breadcrumb (area or Inbox, then its ancestors), a completion
  checkbox, an editable title, **Save as view**, the actions menu button, then chips for the kind, a
  **Backlog** toggle (disabled while done), the date (with clear), and the assignee (with unassign),
  and its note.
- A **person** shows the "Person · open and backlog items" eyebrow, an editable name, **Save as
  view**, and the actions menu button.
- A row in Trash shows a notice; when the row itself was deleted (not only its area or ancestor),
  the notice has **Restore**.

Names and titles are fields that look like text until focused: Enter or leaving the field saves,
Escape puts the stored value back (an outline row's title saves on Escape instead, see below). A
synced change never overwrites a field being edited. The note shows rendered Markdown with **Add a
note** / **Edit note**, which opens an editor in place (Save, Cancel; Escape, leaving the editor, or
Mod+Enter save).

**Groups.** Each labelled group has a heading with its live count; an unlabelled group
(`group_by: none`) is one plain list. Empty groups are left out. An empty view says "Nothing here
yet." (plus "Press N to add a task." where the view takes new rows); an empty Trash says "Trash is
empty."

**Rows.** The outline is an ARIA tree; rows nest to any depth. Each row has:

- a completion checkbox;
- a project icon for projects;
- the title, editable in place;
- chips: **Backlog** for backlog items, the date (relative: Today, Tomorrow, Yesterday, a weekday
  this week, else month and day; styled as overdue when an open or backlog item's date has passed),
  the assignee;
- a note button when the row has a note (opens the note dialog);
- the done/total count of its children, when it has any;
- a dot marked "Waiting to sync" while a pending command touches the row;
- the actions menu button ("Actions for “…”").

The chips open their pickers. Only the row is a tab stop (roving focus); its controls stay out of
the tab order, and clicking one keeps focus on the row, so every control is also a shortcut on the
focused row.

**Adding.** Every view but Trash ends with a dashed "New task" field. It adds where the view adds:
in the area of an area view, as children of an item view, and in Inbox for every other scope. New
rows take what the view's filter needs to stay visible — today's date in Today and This Week,
`backlog` in Backlog, the person of a person view. Wherever new rows are roots (every view but a
project's or task's) a **Project** toggle switches the field to "New project". `N` and `Shift+N`
focus it as a task or a project; Escape clears and leaves it. Where a view takes no rows, `N` opens
quick add instead.

**Opening.** Opening an area, project, task, or person (`O`, the palette, a breadcrumb, a navigation
link) makes it the focused view. **Save as view** opens the view editor prefilled with that focus
view.

## Views and the view editor

**New view** (navigation or palette), **Edit view** (saved view header or palette), and **Save as
view** open one editor:

- **Name.**
- **Shows** — the scope: Everything, Inbox, One area, Inside a project or task, Assigned to a
  person, or Trash, plus the area, item, or person it needs.
- **Status** and **Kind** checkboxes — none checked means all.
- **Date** — any date or none, without a date, with a date, or a range with **From** / **To** that
  take `YYYY-MM-DD`, `today`, `today+N`, `today-N`, `week_start`, or `week_end`.
- **Assignee** — anyone or no one, unassigned, assigned to anyone, or assigned to chosen people.
- **Title or note contains.**
- **Group by** and **Sort by** (with descending).

The view engine's validator checks the form before anything is sent; errors show beside their
fields. Saving an existing view patches it; creating one opens it. An existing view can also be
moved up or down and deleted from the editor; the palette offers **Edit view…**, **Delete view**,
and **Move view up / down** for the focused saved view. Every view write is undoable.

## Keyboard

One table in `web/src/ui/shortcuts.ts` drives the dispatcher, the palette, the row menu, and the
help sheet (`?`). `Mod` is ⌘ on macOS and Ctrl elsewhere. No shortcut fires while a text field,
textarea, or select has focus, or while a dialog is open.

Where each key works:

- **anywhere** — anywhere on the page outside fields and dialogs;
- **target** — on the focused row, or on the focused view's own area, project, task, or person when
  focus rests on the page rather than a control (the arrow keys and `Home` / `End` then enter the
  outline);
- **row** — only on a focused row.

| Keys                    | Where    | Does                                                   |
| ----------------------- | -------- | ------------------------------------------------------ |
| `Mod+K`                 | anywhere | Command palette                                        |
| `Mod+Z`                 | anywhere | Undo                                                   |
| `?`                     | anywhere | Keyboard shortcuts                                     |
| `Q`                     | anywhere | Quick add to Inbox                                     |
| `N`                     | anywhere | New task in this view                                  |
| `Shift+N`               | anywhere | New project in this view                               |
| `Shift+A`               | anywhere | New area                                               |
| `Shift+U`               | anywhere | New person                                             |
| `Shift+Enter`           | row      | New row below                                          |
| `A`                     | target   | Add a subtask                                          |
| `↑` / `↓`               | target   | Previous / next row                                    |
| `Home` / `End`          | target   | First / last row                                       |
| `Escape`                | row      | Leave the outline (to the add field)                   |
| `O`                     | target   | Open as the focused view                               |
| `Tab`                   | row      | Indent (where a row cannot indent, Tab moves focus on) |
| `Shift+Tab`             | row      | Outdent (likewise)                                     |
| `Alt+Shift+↑` / `↓`     | target   | Move up / down among siblings                          |
| `M`                     | target   | Move to an area, Inbox, or under an item…              |
| `Shift+F10` or `Menu`   | target   | Row actions menu                                       |
| `Enter` or `F2`         | target   | Rename (Enter again adds a row below)                  |
| `Space` or `X`          | row      | Complete / reopen                                      |
| `B`                     | target   | Send to backlog / restore from backlog                 |
| `D`                     | target   | Set date…                                              |
| `Shift+D`               | target   | Clear date                                             |
| `P`                     | target   | Assign…                                                |
| `Shift+P`               | target   | Unassign                                               |
| `E`                     | target   | Edit note                                              |
| `C`                     | target   | Change colour (areas)                                  |
| `T`                     | target   | Convert task ⇄ project                                 |
| `Delete` or `Backspace` | target   | Delete (undo brings it back)                           |
| `R`                     | target   | Restore from Trash                                     |

While a row's title is being edited, it behaves like an outliner line:

- `Enter` saves and starts a new row below; on an empty title it returns to the row instead.
- `Escape` saves and returns to the row, so a rename ends without adding a row (`Mod+Z` undoes it).
- `Tab` / `Shift+Tab` save, then indent / outdent and keep editing.
- `Backspace` in an empty title deletes the row and continues editing the row above.

A shortcut whose action does not apply says why in the toast ("Can't indent: there is no row above
it to indent under") and changes nothing.

## Palette

`Mod+K`, **Search…**, or the thumb bar's **Search** opens the command palette, an ARIA combobox: the
field keeps focus while `↑` / `↓`, `PageUp` / `PageDown`, and `Enter` move through and run the
options, each shown with its shortcut. With an empty query it lists, in groups:

- **Actions on “…”** — every action that applies to the focused row, else to the focused view's own
  area, project, task, or person (the same entries as the row menu);
- **Go to** — saved views, areas, people, and Conflicts;
- **Create** — new task or project in this view, quick add to Inbox, new area, new person;
- **Views** — new view, plus edit, delete, and move for the focused saved view, or **Save as view…**
  for a focus view;
- **General** — Undo (naming what it undoes), Keyboard shortcuts, Sync status, **Getting started**
  (the sheet), and **Take the tour**.

Typing ranks entries by label (prefix, then word start, then substring) and keywords, ignoring case
and accents, and adds every project and task (with its area › parent breadcrumb) as a **Go to**
target. The last option is always **Add to Inbox: “…”**, which creates a task with the typed text.

## Pickers and small dialogs

- **Date** — Today, Tomorrow, Next week (the coming Monday), Clear when a date is set, and a native
  date field.
- **Assign** — a searchable list of people; typing a new name offers **New person “…”**, which
  creates the person and assigns them as one undo step; **Unassign** when someone is assigned.
- **Colour** — the area palette from `contract.json` plus **No colour**.
- **Move to** — one searchable list of Inbox and areas (for projects and root tasks) and projects
  and tasks to move under (for tasks), each with its breadcrumb. `M` opens it with every destination
  that applies; the row menu offers **Move to area…** and **Move under…** separately.
- **Note** — Write and Preview tabs over the Markdown body. Leaving the dialog or **Save note**
  (`Mod+Enter`) saves; **Discard changes** does not. Notes render with
  [markdown-it](https://github.com/markdown-it/markdown-it): raw HTML off, unsafe link schemes
  dropped, links opening in a new tab.
- **Quick add**, **New area**, **New person** — one name field each; a new area or person opens as
  the focused view.

## Row menu

Every row and every focused-view header has an actions button that opens the row menu — the touch
path to every action and the same list the palette shows for that target. Entries come from the
action layer's applicability checks: **New task below** / **New project below**, then the applicable
actions in registry order, with reorder split into **Move up**, **Move down**, **Move to top**, and
**Move to bottom**. Each entry shows its shortcut; entries that ask for a value end in "…". On wide
screens the menu is anchored under its button; on narrow screens it is a bottom sheet. `↑` / `↓`,
`Home`, and `End` move through it.

The button is quiet (dimmed) on fine pointers and full strength on hover, on the focused row, and
always on coarse pointers; it is never hidden. On coarse pointers rows are at least 48px tall and
menu, navigation, and option rows at least 44px.

## Undo and the toast

Every write — actions, view edits, conflict dismissals — goes through one path in
`web/src/ui/app.ts` that sends the commands and pushes their inverse on the undo stack. There are no
confirm dialogs: delete is soft, and undo always reaches it.

After each write, one live-region toast says what happened ("Completed “Buy paint”", "Moved
“Hallway” to Home") with **Undo** while it is the latest undoable step, and a dismiss button. It
hides after 8 seconds. `Mod+Z` or the palette's **Undo** undo the newest step ("Undid: …"), one step
at a time; with nothing left the toast says "Nothing to undo". The undo stack lives in the tab and
is lost on reload. On the keyboard layout the toast can also carry a one-time shortcut tip (see
[Getting started](#getting-started)).

## Sync badge

The badge sits in the sidebar footer (top bar on narrow screens) and states the sync engine's phase
in words — **Connecting**, **Synced**, **Syncing** (connected with changes pending), **Offline**,
**Not connected**, or **Server out of date** — followed by "· N pending" and "· N rejected" when
there are any. It opens the sync status dialog:

- a sentence on the current phase (changes are always kept on the device while offline or paused);
- **Waiting to sync** — the pending count;
- **Storage on this device** — persistent, best effort (the browser may clear it), or unknown, from
  `navigator.storage.persist()`;
- **Rejected changes** — each command the server refused, with its error and time, and **Retry**
  (send again) or **Discard**.

## Conflicts

`#/conflicts` lists the conflict rows not yet dismissed, newest first: the rule's summary from
`contract.json`, a link to the affected row (or "not on this device"), the op, and the time.
**Dismiss** deletes one conflict row; **Dismiss all** (with more than one) deletes them all. Both
are undoable.

## Trash

The seed Trash view lists the rows deleted themselves — projects and tasks, then **Areas** and
**People** groups — flat, newest first, each with its kind and deletion time. Rows that are only in
Trash with their area or ancestor stay out. Each row has **Restore** and the row menu; `R` restores
the focused row. Restoring an area or item brings back everything in Trash with it. A focus view of
a row in Trash (from a link or the conflicts list) shows the Trash notice. Trash takes no new rows.

## Getting started

Onboarding sits on top of the real UI. It never writes to the database: its progress lives in this
browser's `localStorage` (`localaction.guide`) only — per device, never synced.

**Welcome.** The first time a device opens a fresh database (no areas, items, or people, deleted
ones included), a "Welcome to LocalAction" card offers **Start the tour** or **Not now**. A database
that already has rows never shows it: the device counts the welcome as answered.

**Tour.** Eight steps over the basics — adding a task, nesting rows, the row menu, search and
commands, undo, saved views, areas, and sync — starting in Inbox. Each step is a non-modal card
("Tour · N of 8") beside the element it is about, which gets an accent ring. The user does the thing
for real and the card moves on by itself (adding a task, opening a row menu, opening the palette,
undoing, …); **Back**, **Next**, and **End tour** (the card's close button, or Escape inside the
card) are always there. The card hides while a modal dialog is open and takes focus only when focus
was already in it; otherwise each step is announced. After the last step, "You're set" offers
**Done** and **More to explore** (the sheet).

**The sheet.** Getting started lists every feature in two groups: **Basics** (the tour's steps) and
**Go further** (dates, backlog, people, notes, moving, projects, focus views, outliner typing,
Trash, conflicts, every shortcut on wide screens, installing the app, and the command line). Each
feature has an explored check, its shortcut on wide screens, one line of copy, and **Show me**,
which closes the sheet and spotlights the feature where it lives with a single card (**Got it**). A
feature counts as explored once it is used or shown; the sheet says "N of M explored". Below the
groups, **Take the tour** restarts the tour at step 1 and **Show shortcut tips** switches tips on or
off. The sheet opens from the navigation footer's **Getting started** button, the palette's
**Getting started** (its **Take the tour** starts the tour directly), and the **Getting started**
button in the keyboard shortcut sheet.

**Shortcut tips.** On the keyboard layout (a wide screen with a fine pointer), the first time an
action with a shortcut is done with the pointer, its toast adds a tip under the message — "Tip:
press D on a focused row", or "from anywhere" for keys that work anywhere. Each shortcut is tipped
once per device; renames, creates, and reordering never are.

## Layout and motion

Light and dark follow the system (`prefers-color-scheme`). The layout never scrolls sideways, uses
`dvh` for full-height regions, and pads fixed chrome with the safe-area insets. Pinch-zoom is never
blocked. Every animation and transition collapses under `prefers-reduced-motion`.
