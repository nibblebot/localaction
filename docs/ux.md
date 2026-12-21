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
- **Areas** — mark (the area's Lucide icon in its colour, else its colour dot), name, and open-item
  count; **+** creates an area. A sub-area is listed nested under its parent, indented, with its own
  mark and count; its parent's count includes the sub-area's items. Areas nest two levels deep at
  most, so a sub-area has no sub-areas of its own.
- **People** — avatar (a rounded square), name, and the count of their open and backlog items; **+**
  creates a person.
- **Conflicts** — with the count of undismissed conflicts.
- A footer with the sync badge and buttons for the Getting started sheet and the keyboard shortcut
  sheet.

An area's **mark** is its Lucide icon (`i`, or **Change icon…**) drawn in its colour, or, without an
icon, its colour dot. It appears wherever the area is offered or named: the navigation, the area
header, the palette, the Move to picker, the `+area` suggestions and preview of the add fields, and
— only when the area has an icon — its group heading (grouped by area) and its Trash row.

Counts include nested rows. Done rows count only in views whose filter asks for `done`; Trash counts
every row.

Every modal surface (palette, pickers, row menus, editors, the drawer) is a native modal `<dialog>`:
the page behind it is inert, Escape or the backdrop closes it, and focus returns to where it was —
or to a neighbouring row if that row left the view. On narrow screens pickers, editors, and row
menus open as bottom sheets.

## Routes

The main pane shows one focused view, named by the location hash:

| Hash                   | Shows                                                                               |
| ---------------------- | ----------------------------------------------------------------------------------- |
| `#/v/<viewId>`         | A saved view (seed views: `inbox`, `today`, `week`, `backlog`, `logbook`, `trash`). |
| `#/a/<areaId>`         | An area as an unsaved focus view.                                                   |
| `#/i/<itemId>`         | A task as an unsaved focus view (its subtree).                                      |
| `#/p/<personId>`       | A person's open and backlog items.                                                  |
| `#/q/<def>`            | A query: an unsaved view definition (see [Queries](#queries)).                      |
| `#/v/<viewId>/q/<def>` | A draft of that saved view; `#/a/…/q/…`, `#/i/…/q/…`, `#/p/…/q/…` alike.            |
| `#/conflicts`          | The conflicts list.                                                                 |

`<def>` is a view definition (contract §9) as percent-encoded JSON; one that the view validator
rejects makes the hash unknown. Any other hash is replaced with `#/v/inbox`. A route whose row is
not on the device (deleted view, unknown id, not synced yet) shows "Not found" with a link to Inbox;
a draft still shows when the view it edits is gone. Back, forward, and deep links work through the
hash.

## The focused view

One renderer draws every view: a header, the view engine's groups, and an add field.

**Header.**

- A saved view shows its name and **Edit view**.
- An **area** shows the "Area" eyebrow, its colour button (showing the area's mark), an editable
  name, **Save as view**, the actions menu button, and its note. A sub-area shows a breadcrumb
  linking to its parent area in place of the eyebrow.
- A **task** shows a breadcrumb (area or Inbox, then its ancestors), a completion checkbox, an
  editable title, **Save as view**, the actions menu button, then chips for the **Backlog** toggle
  (disabled while done), the date (with clear), and the assignee (avatar and name, with unassign),
  and its note.
- A **person** shows the "Person · open and backlog items" eyebrow, their avatar as a button that
  opens the [photo dialog](#pickers-and-small-dialogs), an editable name, **Save as view**, and the
  actions menu button.
- A **query** shows the "Edited view" eyebrow and the name of the view it edits, or "Query" as both
  when it edits none ([Drafts](#drafts)).
- A row in Trash shows a notice; when the row itself was deleted (not only its area or ancestor),
  the notice has **Restore**.
- Every header, Trash's too, ends with the [query bar](#the-query-bar).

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
- the title, editable in place;
- the **Area** control: the area's mark and name, or a quiet icon button to set one; it changes or
  sets the area of the task's root (a nested row inherits and changes its root's area);
- the **Date** control: the date (relative: Today, Tomorrow, Yesterday, a weekday this week, else
  month and day; styled as overdue when an open or backlog item's date has passed), or a quiet icon
  button to set one;
- the **Person** control: the assignee (a rounded-square avatar and name, its avatar the same size
  as the sidebar's), or a quiet icon button to assign one;
- a live **Backlog** chip for backlog items;
- a note button when the row has a note (opens the note dialog);
- the done/total count of its children, when it has any;
- a dot marked "Waiting to sync" while a pending command touches the row;
- the actions menu button ("Actions for “…”").

The Area, Date, and Person controls open their pickers in place; a set value shows as a chip, an
unset Date or Person shows a quiet icon button (`d` and `p` do the same from the keyboard, and `m`
opens the move picker). Only the row is a tab stop (roving focus); its controls stay out of the tab
order, and clicking one keeps focus on the row, so every control is also a shortcut on the focused
row.

**Done items.** Inbox, Today, This Week, Backlog, areas, tasks, people, and new views leave done
items out, so a completed row leaves the view (the toast's **Undo** brings it back; focus moves to
the next row). **Show done** in the query bar opens a [draft](#drafts) of the view with them back in
place, under a Done group where the view groups by status. The **Logbook** seed view lists every
done item by area, most recently completed first, with any open subtasks still under them; `o` on
one opens it, and a done task's page (or a page under a done task) shows all of its subtasks, done
ones included.

**Adding.** Every view but Trash and a view of done items alone (the Logbook) ends with a dashed
"New task" field. It adds where the view adds: in the area of an area view, as children of an item
view, and in Inbox for every other scope. New rows take what the view's filter needs to stay visible
— today's date in Today and This Week, `backlog` in Backlog, the person of a person view. `n`
focuses it; Escape clears and leaves it. Where a view takes no rows, `n` opens quick add instead.

**Codes when adding.** Quick add, the view's add field, and the palette's add option read short
codes in the [Codes](#codes) notation: `+Area` puts the row at the root of that area (`+inbox` in
Inbox), `@Person` assigns it (`@none` leaves it unassigned), and `!date` dates it — `!today`,
`!tomorrow`, `!2026-12-24`, `!+3d`, or `!+3 days`. So `Buy milk +Home @Dad !tomorrow` adds “Buy
milk” to Home, assigned to Dad, for tomorrow. Codes leave the title and win over the view's
defaults; the rest of those defaults still apply, wherever the row goes. As you type, the codes show
as chips under the field (the palette's option reads `Add “Buy milk” · Home · Dad · Tomorrow`), and
a new top-level row's toast names the area or Inbox it went to. An unknown, ambiguous, or trashed
name, a bad date, or a title made only of codes shows its error under the field instead; adding then
creates nothing and keeps the text to fix. In quick add and the view's add field, a list under the
field also offers what the code at the caret can name: `+` the areas (a sub-area as “Parent › Sub”)
and Inbox, `@` the people and Unassigned, and `!` the date words, each with the day it means today.
Typing narrows it to the options with a word starting with what is typed (`+Ho` keeps Home, `@may`
Aunt May); `↑` / `↓` move through it, and `Enter`, `Tab`, or a tap picks the highlighted option,
completing the code with a space after it. When the code already names the highlighted option
exactly, `Enter` adds the task instead. Escape closes just the list and keeps the text; typing or
moving the caret opens it again. Renaming an outline row takes its text literally: codes work only
when adding.

**Opening.** Opening an area, task, or person (`o`, the palette, a breadcrumb, a navigation link)
makes it the focused view. **Save as view** opens the view editor prefilled with that focus view.

## Views and the view editor

**New view** (navigation or palette), **Edit view** (saved view header or palette), and **Save as
view** open one editor:

- **Name.**
- **Shows** — the scope: Everything, Inbox, One area, Inside a task, Assigned to a person, or Trash,
  plus the area, task, or person it needs.
- **Status** checkboxes — none checked means all.
- **Date** — any date or none, without a date, with a date, or a range with **From** / **To** that
  take `YYYY-MM-DD`, `today`, `today+N`, `today-N`, `week_start`, or `week_end`.
- **Assignee** — anyone or no one, unassigned, assigned to anyone, or assigned to chosen people.
- **Title or note contains.**
- **Group by** and **Sort by** (with descending).

The view engine's validator checks the form before anything is sent; errors show beside their
fields. Saving an existing view patches it; creating one opens it. An existing view can also be
moved up or down and deleted from the editor; the palette offers **Edit view…**, **Delete view**,
and **Move view up / down** for the focused saved view. Every view write is undoable.

## Queries

Every view has a query: its definition (contract §9) as one line of text, written in the same short
codes that quick add and the add fields read. The header's query bar shows it and takes an edited
one, so any combination of filters is a few keystrokes away without saving a view.

### Codes

Text splits into tokens at whitespace; a double-quoted segment (`"…"`) keeps its spaces and takes
the escapes `\"` and `\\`.

- `+<ref>` names an area. `+inbox` means Inbox; a quoted `+"inbox"` is an area named inbox.
- `@<ref>` names a person. `@none` means unassigned; `@any` (anyone assigned) works in queries only.
- `!<date>` is a date.

A token is a code only when its sigil is followed by a letter, a digit, or `"` (for `!`, also `+`,
`-`, or `.`); anything else is plain text, so `+`, `@`, `!!!`, and `C++` are text. A backslash
before the sigil makes a code text: `\@home` is the text `@home`.

**Names.** A `<ref>` is a bare word, a quoted name, or `id:<id>`:

- `id:<id>` is the row with that id. Queries accept a row in Trash; adding refuses it.
- Otherwise the name (the title, for tasks) must match exactly, ignoring case, among the rows not in
  Trash. One match is the row; more are an error ("2 areas are named “Home”").
- A bare word that matches no name exactly may be the start of one name: `+ho` is Home. When it
  starts several, the error names up to three of them; when it starts none, the error is "No area
  named “ho”" (or "No person named …", "No task titled …").
- A quoted name is never a reserved word (`inbox`, `none`, `any`) and never matches by its start.

**Dates**, ignoring case: `!today`, `!tomorrow`, `!yesterday`, `!week_start`, `!week_end`, a day
such as `!2026-12-24`, or a number of days or weeks from today, `!+3` or `!-2`, with an optional
unit `d`, `day`, `days`, `w`, `week`, or `weeks`, either attached (`!+3d`, `!+2weeks`) or as the
next word (`!+3 days`). A view definition stores `!tomorrow` as `today+1`, `!yesterday` as
`today-1`, N days as `today+N` (`!+0` as `today`), N weeks as `today+7N`, and the rest as written.
Written back, `today+1` reads `!tomorrow`, `today-1` reads `!yesterday`, and `today+N` and `today-N`
read `!+Nd` and `!-Nd`. Queries also take `!none` (no date), `!any` (any date), and ranges:
`!today..+7d`, `!..today` (up to), and `!2026-12-01..` (from). A single date means that one day.

### Query keys

Besides the codes, a query reads these words. Each key appears at most once.

- **Scope** — at most one of `+Area`, `+inbox`, `under:<ref>` (the subtree of a task, by title), and
  `in:trash`; without one, a query shows everything.
- **People** — every `@Person` joins the assignee filter (assigned to any of them); `@none` and
  `@any` stand alone.
- `status:open,backlog,done` — a comma list without spaces.
- `!<date>` — the date filter.
- `group:none|status|area|date|person` — grouping, `none` by default.
- `sort:position|date|title|created|updated|completed|deleted` — sorting, `position` by default; a
  `-` before the key reverses it (`sort:-date`).
- Every other word is text that the title or note must contain; the words join with single spaces,
  and quotes keep the rest as typed (`"due: Friday"`). An unquoted `word:` that is no key is an
  error ("Unknown key “due:”").

Written back, a query takes one order: the scope (a person view's own person as `@Person`), the
people, `status:`, the date, `group:`, `sort:`, then the text, leaving out the defaults. A name is
written bare when it reads back as the same row, quoted when that name is unique, and as `id:<id>`
otherwise. So Today reads `status:open !..today group:area sort:date`, Inbox
`+inbox status:open,backlog group:status`, and Everything with no filter is empty.

### The query bar

Every view's header ends with one row of controls: the Area and Person selects and **Show done**,
then a **Query** field taking the rest of the line (on a narrow screen the selects take the first
line, and Show done and the field wrap beneath them). `/` or the palette's **Edit query** focuses
the field with its text selected. It shows the view's query and follows the view while it is not
being edited. Enter applies an edited query; an error marks the field invalid, says what is wrong
under it, and selects the token at fault. Escape puts the view's query back and leaves the field.

The **Area** select (Any area, Inbox, then the areas in navigation order, each sub-area labelled
"Parent › Sub") and the **Person** select (Anyone, Unassigned, Assigned, then the people, plus
"Several people" when the query names more than one) narrow the view to an area, a person, or both,
keeping the rest of the query. So a person's page with Home picked shows their items in Home: one
query per pair, no saved view needed. A task's subtree and Trash have no Area select; Trash has no
Person select either.

**Show done** (a toggle button, pressed while the view shows done items) adds `done` to the query's
status list or takes it out; a query without a status list shows every status, and hiding done gives
it `status:open,backlog`. It keeps focus, so a second press puts the view back. Trash and the
Logbook (`done` alone) have none.

### Drafts

Applying a query that differs from the view's own definition opens a draft of it, an unsaved view at
`#/v/<viewId>/q/<def>` (or under the area, item, or person it started from): it survives a reload,
and Back returns to the previous query. The draft's header shows the "Edited view" eyebrow and the
view's name, the query bar, and:

- **Save** (a draft of a saved view) — writes the query into that view, undoably, and shows it;
- **Save as view…** — the view editor, prefilled with the draft, to create a new view;
- **Reset** — back to the view as it is.

Applying the view's own definition again returns to the view itself, and the navigation keeps the
view's link highlighted while a draft of it shows. The palette offers the same three as **Save
view**, **Save as view…**, and **Reset query**.

**Palette queries.** When the typed text parses as a query, the palette adds **Query: “…”** (group
Query), which opens it on its own at `#/q/<def>`, titled "Query". A title, with or without
`+area @person !date` codes, keeps the add option first, so `Enter` still adds; text only a query
reads (`status:`, `group:`, a date range, `@any`, …) or that cannot be added puts the query first.

## Keyboard

One table in `web/src/ui/shortcuts.ts` drives the dispatcher, the palette, the row menu, and the
help sheet (`?`). `Mod` is ⌘ on macOS and Ctrl elsewhere. A letter pressed alone shows lowercase
(`d`); a capital appears only in a chord (`Shift+D`), so a key cap never reads as Shift+letter. No
shortcut fires while a text field, textarea, or select has focus, or while a dialog is open.

Where each key works:

- **anywhere** — anywhere on the page outside fields and dialogs;
- **target** — on the focused row, or on the focused view's own area, task, or person when focus
  rests on the page rather than a control (the arrow keys and `Home` / `End` then enter the
  outline);
- **row** — only on a focused row.

| Keys                    | Where    | Does                                                   |
| ----------------------- | -------- | ------------------------------------------------------ |
| `Mod+K`                 | anywhere | Command palette                                        |
| `Mod+Z`                 | anywhere | Undo                                                   |
| `?`                     | anywhere | Keyboard shortcuts                                     |
| `/`                     | anywhere | Edit the view's query                                  |
| `q`                     | anywhere | Quick add to Inbox                                     |
| `n`                     | anywhere | New task in this view                                  |
| `Shift+A`               | anywhere | New area                                               |
| `Shift+U`               | anywhere | New person                                             |
| `Shift+Enter`           | row      | New row below                                          |
| `a`                     | target   | Add a subtask                                          |
| `↑` / `↓`               | target   | Previous / next row                                    |
| `Home` / `End`          | target   | First / last row                                       |
| `Escape`                | row      | Leave the outline (to the add field)                   |
| `o`                     | target   | Open as the focused view                               |
| `Tab`                   | row      | Indent (where a row cannot indent, Tab moves focus on) |
| `Shift+Tab`             | row      | Outdent (likewise)                                     |
| `Alt+Shift+↑` / `↓`     | target   | Move up / down among siblings                          |
| `m`                     | target   | Move to an area, Inbox, under an item; nest an area…   |
| `Shift+F10` or `Menu`   | target   | Row actions menu                                       |
| `Enter` or `F2`         | target   | Rename (Enter on a row just added starts the next row) |
| `Space` or `x`          | row      | Complete / reopen                                      |
| `b`                     | target   | Send to backlog / restore from backlog                 |
| `d`                     | target   | Set date…                                              |
| `Shift+D`               | target   | Clear date                                             |
| `p`                     | target   | Assign…                                                |
| `Shift+P`               | target   | Unassign                                               |
| `e`                     | target   | Edit note                                              |
| `c`                     | target   | Change colour (areas)                                  |
| `i`                     | target   | Change icon (areas) / set photo… (people)              |
| `Shift+I`               | target   | Remove photo (people)                                  |
| `Delete` or `Backspace` | target   | Delete (undo brings it back)                           |
| `r`                     | target   | Restore from Trash                                     |

While a row's title is being edited, it behaves like an outliner line:

- `Enter` saves. On a row just added (`Shift+Enter`, `a`, or the previous row's `Enter`) it also
  starts the next row, so a run of new rows chains with `Enter`; on a rename, or an empty title, it
  returns to the row instead.
- `Escape` saves and returns to the row (`Mod+Z` undoes it).
- `Tab` / `Shift+Tab` save, then indent / outdent and keep editing.
- `Backspace` in an empty title deletes the row and continues editing the row above.

A shortcut whose action does not apply says why in the toast ("Can't indent: there is no row above
it to indent under") and changes nothing.

## Palette

`Mod+K`, **Search…**, or the thumb bar's **Search** opens the command palette, an ARIA combobox: the
field keeps focus while `↑` / `↓`, `PageUp` / `PageDown`, and `Enter` move through and run the
options, each shown with its shortcut. With an empty query it lists, in groups:

- **Actions on “…”** — every action that applies to the focused row, else to the focused view's own
  area, task, or person (the same entries as the row menu);
- **Go to** — saved views, areas (a sub-area as "Parent › Sub"), people, and Conflicts;
- **Create** — new task in this view, quick add to Inbox, new area, **New sub-area…** (on a
  top-level area's page, opening New area with that area already chosen under Inside), new person;
- **Views** — new view, plus edit, delete, and move for the focused saved view, **Save as view…**
  for a focus view, or **Save view**, **Save as view…**, and **Reset query** for a draft
  ([Drafts](#drafts)), and **Show done items** / **Hide done items** where the view has the toggle;
- **General** — **Edit query** (where the view has one), Undo (naming what it undoes), Keyboard
  shortcuts, Sync status, **Getting started** (the sheet), and **Take the tour**.

Typing ranks entries by label (prefix, then word start, then substring) and keywords, ignoring case
and accents, and adds every task (with its area › parent breadcrumb) as a **Go to** target. The last
options are always the add option (**Add to Inbox: “…”**, or the parsed title and codes) and, when
the text parses as one, the query ([Palette queries](#drafts)).

## Pickers and small dialogs

- **Date** — Today, Tomorrow, Next week (the coming Monday), Clear when a date is set, and a native
  date field.
- **Assign** — a searchable list of people with their avatars; typing a new name offers **New person
  “…”**, which creates the person and assigns them as one undo step; **Unassign** when someone is
  assigned.
- **Colour** — the area palette from `contract.json` plus **No colour**.
- **Icon** — a searchable grid of the Lucide area icons from `contract.json`, drawn in the area's
  colour, plus **No icon**. Typing filters by name and Lucide tags (for example `money` finds
  **Circle Dollar Sign**); Enter chooses the first match, and the full set scrolls when the search
  is empty.
- **Photo** — **Choose image** opens the file picker; the image then shows in a square stage with
  the crop square over it, starting as the largest centred square. Drag the square (mouse or one
  finger) or focus it and use the arrow keys (`Shift` for bigger steps) to move it; pinch, the
  wheel, the **Zoom** slider, or `+` / `-` to zoom. **Save photo** stores the square, scaled to 192
  px, as a JPEG ([contract §3](./contract.md#3-commands)); **Remove photo** (shown before an image
  is chosen, when there is a photo) clears it. A file the browser cannot open as an image shows an
  error and leaves the dialog as it was. Both are undoable like any other write.
- **Move to** — one searchable list of Inbox and areas (for root tasks) and tasks to move under,
  each with its breadcrumb. `m` opens it with every destination that applies; the row menu offers
  **Move to area…** and **Move under…** separately. Areas are listed in navigation order and a
  sub-area reads "Parent › Sub", so same-named sub-areas of different parents stay apart.
- **Nest in area** — for an area: a searchable list of **Top level** (when the area is a sub-area)
  and the top-level areas it can go inside, never itself or its current parent. `m` on an area's
  page opens it, as do **Nest in area…** in the palette and in the actions menu of its header. The
  area goes last among its new siblings. An area with sub-areas of its own cannot nest (that would
  be three levels deep), and with nowhere to go the action says why; undo puts the area back under
  its old parent at its old place.
- **Note** — Write and Preview tabs over the Markdown body. Leaving the dialog or **Save note**
  (`Mod+Enter`) saves; **Discard changes** does not. Notes render with
  [markdown-it](https://github.com/markdown-it/markdown-it): raw HTML off, unsafe link schemes
  dropped, links opening in a new tab.
- **Quick add**, **New area**, **New person** — one name field each; a new area or person opens as
  the focused view. **New area** also has an **Inside** field (Top level, or one of the top-level
  areas) that makes the new area a sub-area; it is hidden while there is no top-level area to put it
  in.

## Row menu

Every row and every focused-view header has an actions button that opens the row menu — the touch
path to every action and the same list the palette shows for that target. Entries come from the
action layer's applicability checks: **New task below**, then the applicable actions in registry
order, with reorder split into **Move up**, **Move down**, **Move to top**, and **Move to bottom**.
Each entry shows its shortcut; entries that ask for a value end in "…". On wide screens the menu is
anchored under its button; on narrow screens it is a bottom sheet. `↑` / `↓`, `Home`, and `End` move
through it.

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

The seed Trash view lists the rows deleted themselves — tasks, then the **Areas** and **People**
groups — flat, newest first, each labelled Task, Area, or Person with its deletion time. Rows that
are only in Trash with their area or ancestor stay out. Each row has **Restore** and the row menu;
`r` restores the focused row. Restoring an area or item brings back everything in Trash with it. A
focus view of a row in Trash (from a link or the conflicts list) shows the Trash notice. Trash takes
no new rows.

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
**Go further** (dates, backlog, done items, people, notes, moving, focus views, outliner typing,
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
