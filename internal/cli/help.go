package cli

import (
	"fmt"
	"strconv"
	"strings"

	"github.com/nibblebot/localaction/internal/contract"
)

// helpEntry documents one verb form: synopsis, what it does, its flags, and examples with output.
type helpEntry struct {
	path     string
	summary  string
	about    string
	flags    []string // "--flag ARG  description" lines
	examples []string // "$ command" lines followed by their output
}

// Example ids shared by the help texts.
const (
	exArea   = "0b6c1d2e-7f80-4a91-b2c3-d4e5f6a7b8c9"
	exParent = "5e6f7a8b-9c0d-4e1f-a2b3-c4d5e6f7a8b9"
	exTask   = "3f2a9c1e-5b7d-4c1a-9e8f-0a1b2c3d4e5f"
	exPerson = "9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a"
	exSub    = "2d3e4f5a-6b7c-4d8e-9f0a-1b2c3d4e5f6a" // a sub-area of exArea
)

// exTaskRow is a full item row as the API sends it.
var exTaskRow = `{"area_id":null,"assignee_id":null,"body":"Two coats","completed_at":null,` +
	`"created_at":"2026-12-06T09:30:00.000Z","date":"2026-12-07","deleted_at":null,"id":"` + exTask +
	`","parent_id":"` + exParent + `","position":"a1","status":"open","title":"Paint the hall",` +
	`"updated_at":"2026-12-06T09:30:00.000Z"}`

func helpEntries() []helpEntry {
	colors := strings.Join(contract.Enum("color"), ", ")
	version := strconv.Itoa(contract.SchemaVersion())
	icons := "a Lucide icon name (e.g. house, star, briefcase; `localaction schema` lists all)"
	avatarSize := strconv.Itoa(contract.Avatar().Size)
	return []helpEntry{
		{
			path:    "add",
			summary: "create an area, task, or person",
			about: `localaction add area <name> [--parent ID] [--color C] [--icon I] [--body TEXT|-]
localaction add task <title> [--parent ID|--area ID] [--date D] [--assignee ID]
                     [--status open|backlog] [--body TEXT|-] [--before ID|--after ID]
localaction add person <name>

Creates one row and prints it. The new id is a random UUID v4, or with --idempotency-key a UUID
derived from the key, so a retried invocation creates the same row once. Words after the form
join into the title or name. A task goes under --parent, at the root of --area, or in the Inbox
(neither flag). Without --before/--after the row is appended last among its siblings;
--before/--after place it next to that sibling and, without --parent/--area, in that sibling's
placement. An area is top-level, or with --parent a sub-area of that area, appended last among
its sub-areas; areas nest two levels deep, so the parent must be a live top-level area (a
sub-area, an area in Trash, or an unknown id fails before anything is sent: usage error, exit 2,
or exit 3 for an unknown id).`,
			flags: []string{
				"--area ID            (task) root of this area; default the Inbox",
				"--parent ID          (task) child of this task; (area) sub-area of this top-level area",
				"--before ID          (task) right before this sibling",
				"--after ID           (task) right after this sibling",
				"--date D             (task) YYYY-MM-DD, today, tomorrow, or +N days",
				"--assignee ID        (task) person id",
				"--status S           (task) open (default) or backlog",
				"--body TEXT|-        (area, task) note; - reads it from stdin",
				"--color C            (area) " + colors,
				"--icon I             (area) " + icons,
			},
			examples: []string{
				"$ localaction add area Home --color blue --icon house",
				"created area " + exArea + ": Home",
				"$ localaction add area Garden --parent 0b6c1d2e",
				"created area " + exSub + ": Garden",
				"$ localaction add task Renovate --area 0b6c1d2e",
				"created task " + exParent + ": Renovate",
				`$ echo "Two coats" | localaction add task "Paint the hall" --parent 5e6f7a8b --date 2026-12-07 --body - --json`,
				`{"ok":true,"results":[{"id":"` + exTask + `","seq":14,"duplicate":false,"row":` + exTaskRow + `,"conflicts":[]}]}`,
				"$ localaction add person Ann",
				"created person " + exPerson + ": Ann",
			},
		},
		{
			path:    "ls",
			summary: "list rows; default: open items as an indented tree by area",
			about: `localaction ls [--area ID|--inbox|--parent ID] [--status S[,S]|--all] [--assignee ID]
               [--date-from D] [--date-to D]
localaction ls tasks [same flags]
localaction ls areas|people|views [--all]
localaction ls trash

Without a type, lists open items as an outline grouped by area (Inbox first, then areas in
order, each followed by its sub-areas, headed "Parent › Sub"); children nest under their parent.
--area of a top-level area lists its sub-areas' items too, one group each. Items in Trash (an item
of an area whose parent area is deleted included) never appear, and a done or backlog
parent hides its subtree unless --status (or --all) includes that status. An item whose parent is
filtered out moves up to its nearest listed ancestor. tasks lists the same selection flat. Human
lines read "<short id> <[ ] open | [-] backlog | [x] done> <title>" plus the date and
"@assignee". ls areas lists areas in the same outline order, each sub-area indented under its
parent; its rows carry "parent_id" (null for a top-level area).

--json prints an array of rows in outline order. ls trash prints {"table","id","row"} entries
(deleted areas, items, and people, most recently deleted first).`,
			flags: []string{
				"--area ID            only items of this area and, for a top-level area, its sub-areas",
				"--inbox              only items in the Inbox",
				"--parent ID          only descendants of this task",
				"--status S[,S]       statuses to list: open, backlog, done (default open)",
				"--all                every status; for areas, people, views also rows in Trash (a sub-area of a deleted area included)",
				"--assignee ID        only items assigned to this person",
				"--date-from D        only items dated on or after D",
				"--date-to D          only items dated on or before D",
			},
			examples: []string{
				"$ localaction ls",
				"Inbox",
				"  7a1b2c3d [ ] Call the plumber  2026-12-07",
				"Home  0b6c1d2e",
				"  5e6f7a8b [ ] Renovate",
				"    3f2a9c1e [ ] Paint the hall  2026-12-07  @Ann",
				"Home › Garden  2d3e4f5a",
				"  4a5b6c7d [ ] Weed the beds",
				"$ localaction ls areas",
				"0b6c1d2e  Home  (blue)",
				"  2d3e4f5a  Garden",
				"$ localaction ls tasks --status open,backlog --date-to today --json",
				`[` + exTaskRow + `]`,
				"$ localaction ls trash --json",
				`[{"table":"areas","id":"` + exArea + `","row":{"body":"","color":"blue","created_at":"…","deleted_at":"2026-12-06T10:00:00.000Z","icon":"house","id":"` + exArea + `","name":"Home","parent_id":null,"position":"a0","updated_at":"…"}}]`,
			},
		},
		{
			path:    "show",
			summary: "show one row with its children, sub-areas and contents, or assigned items",
			about: `localaction show <id>

Shows any row by id or unique id prefix (at least 6 characters). An item comes with its
children, an area with its sub-areas and its own root items, a person with the items assigned to
them (all statuses, not in Trash). A top-level area's contents leave out its sub-areas' items:
list them with "ls --area". --json prints {"table","row"} plus "children" (items), "sub_areas"
and "contents" (areas; sub_areas holds the live sub-areas, [] for a sub-area), or "assigned"
(people), each an array of rows in order.`,
			examples: []string{
				"$ localaction show 5e6f7a8b",
				"task " + exParent,
				"id: " + exParent,
				"title: Renovate",
				"status: open",
				"…",
				"children:",
				"  3f2a9c1e [ ] Paint the hall  2026-12-07",
				"$ localaction show 5e6f7a8b --json",
				`{"children":[` + exTaskRow + `],"row":{"area_id":"` + exArea + `","title":"Renovate","…":"…"},"table":"items"}`,
				"$ localaction show 0b6c1d2e",
				"area " + exArea,
				"id: " + exArea,
				"name: Home",
				"…",
				"sub_areas:",
				"  2d3e4f5a  Garden",
				"contents:",
				"  5e6f7a8b [ ] Renovate",
				"$ localaction show 0b6c1d2e --json",
				`{"contents":[{"title":"Renovate","…":"…"}],"row":{"id":"` + exArea + `","name":"Home","parent_id":null,"…":"…"},"sub_areas":[{"id":"` + exSub + `","name":"Garden","parent_id":"` + exArea + `","…":"…"}],"table":"areas"}`,
			},
		},
		{
			path:    "set",
			summary: "change fields of a row (one patch command)",
			about: `localaction set <id> [--title T|--name T] [--body TEXT|-] [--color C|--no-color]
                [--icon I|--no-icon] [--avatar FILE|--no-avatar] [--date D|--no-date]
                [--assignee ID|--unassign] [--status open|backlog]

Sends one patch with every field given. --title and --name both rename: tasks have a title,
areas, people, and views a name. --avatar reads a PNG, JPEG, or GIF file and sends its centred
square, scaled to ` + avatarSize + ` pixels, as the person's photo (the web app lets you pick the
square). --status done is what "localaction done" sends. Editing a row in Trash applies but
reports conflict edit_in_trash (exit 5).`,
			flags: []string{
				"--title T, --name T  rename (any row but a conflict)",
				"--body TEXT|-        (area, task) note; - reads it from stdin",
				"--color C            (area) " + colors,
				"--no-color           (area) clear the colour",
				"--icon I             (area) " + icons,
				"--no-icon            (area) clear the icon",
				"--avatar FILE        (person) photo from a PNG, JPEG, or GIF file",
				"--no-avatar          (person) remove the photo",
				"--date D             (task) YYYY-MM-DD, today, tomorrow, or +N days",
				"--no-date            (task) clear the date",
				"--assignee ID        (task) assign to this person",
				"--unassign           (task) clear the assignee",
				"--status S           (task) open or backlog (send to / restore from the backlog)",
			},
			examples: []string{
				"$ localaction set 3f2a9c1e --date tomorrow --assignee 9d8c7b6a",
				"updated task " + exTask + ": Paint the hall",
				`$ printf 'Two coats\nthen trim' | localaction set 3f2a9c1e --body - --json`,
				`{"ok":true,"results":[{"id":"` + exTask + `","seq":15,"duplicate":false,"row":{"body":"Two coats\nthen trim","id":"` + exTask + `","…":"…"},"conflicts":[]}]}`,
			},
		},
		{
			path:    "mv",
			summary: "move or reorder an item, nest or reorder an area, or reorder a view",
			about: `localaction mv <id> [--area ID|--inbox|--parent ID]
                    [--before ID|--after ID|--first|--last|--up|--down]
localaction mv <area id> [--parent ID|--top] [--before ID|--after ID|--first|--last|--up|--down]
localaction mv <id> --indent|--outdent

Placement flags move a task: to the root of an area or the Inbox, or under another task. Order
flags place it among its siblings (in the new placement when one is given; --before/--after
alone use that sibling's placement). --up/--down swap it with the adjacent sibling. --indent
moves a task under its previous sibling, last among that sibling's children; --outdent moves it
into its parent's placement, right after the parent. Views take order flags only. An area takes
--parent (nest it under a top-level area, appended last among that area's sub-areas) or --top (move
it to the top level, appended last); its siblings are the areas with the same parent, and
--before/--after alone use that sibling's parent. Areas nest two levels deep: nesting under a
sub-area, under itself, under an area in Trash, or an area that has live sub-areas of its own fails
before anything is sent (usage error, exit 2). A move that changes nothing sends nothing. Moves
the server cannot carry out (a missing target, a cycle, a target in Trash) leave the item in place
and exit 5 with the conflict rule.`,
			flags: []string{
				"--area ID            (task) to the root of this area",
				"--inbox              (task) to the root of the Inbox",
				"--parent ID          (task) under this task; (area) under this top-level area; appended last unless an order flag says",
				"--top                (area) to the top level",
				"--before ID          right before this sibling",
				"--after ID           right after this sibling",
				"--first              first among its siblings",
				"--last               last among its siblings",
				"--up                 swap with the previous sibling",
				"--down               swap with the next sibling",
				"--indent             (task) under the previous sibling",
				"--outdent            (task) to after its parent",
			},
			examples: []string{
				"$ localaction mv 3f2a9c1e --up",
				"moved task " + exTask + ": Paint the hall",
				"$ localaction mv 3f2a9c1e --area 0b6c1d2e --first --json",
				`{"ok":true,"results":[{"id":"` + exTask + `","seq":16,"duplicate":false,"row":{"area_id":"` + exArea + `","parent_id":null,"position":"Zz","…":"…"},"conflicts":[]}]}`,
				"$ localaction mv 2d3e4f5a --parent 0b6c1d2e --json",
				`{"ok":true,"results":[{"id":"` + exSub + `","seq":17,"duplicate":false,"row":{"name":"Garden","parent_id":"` + exArea + `","position":"a1","…":"…"},"conflicts":[]}]}`,
				"$ localaction mv 2d3e4f5a --top",
				"moved area " + exSub + ": Garden",
			},
		},
		statusEntry("done", "done", "mark tasks done (stamps completed_at)"),
		statusEntry("reopen", "open", "mark tasks open again"),
		{
			path:    "rm",
			summary: "move rows to Trash (soft delete; undo with restore)",
			about: `localaction rm <id>…

Soft-deletes each row: areas, tasks, people, views; on a conflict row it dismisses the conflict.
Deleting an area or task sends everything under it to Trash with it; for an area that includes
its sub-areas and their items. Deleting a row that is already deleted succeeds and changes
nothing ("row": null in --json output).`,
			examples: []string{
				"$ localaction rm 3f2a9c1e 0b6c1d2e",
				"deleted task " + exTask + ": Paint the hall",
				"deleted area " + exArea + ": Home",
				"$ localaction rm 3f2a9c1e --json",
				`{"ok":true,"results":[{"id":"` + exTask + `","seq":18,"duplicate":false,"row":null,"conflicts":[]}]}`,
			},
		},
		{
			path:    "restore",
			summary: "bring rows back from Trash",
			about: `localaction restore <id>…

Undoes rm. Restoring an area brings back everything in it. An item whose parent or area is still
in Trash is restored to the end of the Inbox instead (conflict restore_to_inbox, exit 5). A
sub-area whose parent area is still in Trash, or has become a sub-area itself, is restored as a
top-level area, last (conflict restore_to_top_level, exit 5).`,
			examples: []string{
				"$ localaction restore 0b6c1d2e --json",
				`{"ok":true,"results":[{"id":"` + exArea + `","seq":19,"duplicate":false,"row":{"deleted_at":null,"id":"` + exArea + `","name":"Home","…":"…"},"conflicts":[]}]}`,
			},
		},
		{
			path:    "log",
			summary: "read the change log, or follow it live",
			about: `localaction log [--after N] [--limit N]
localaction log --follow [--after N]

Prints changes with seq greater than --after (default 0). --json prints one page:
{"changes":[change…],"cursor":<last seq returned or N>,"more":<bool>}; continue with
--after <cursor> while "more" is true. --follow streams changes as they happen, reconnecting when
the stream drops, until interrupted; with --json it prints one change object per line. A change
is {"seq","client_id","client_seq","created_at","command","rows"} (rows: after-images).`,
			flags: []string{
				"--after N            changes after this seq (default 0)",
				"--limit N            changes per page, 1-1000 (default 100)",
				"--follow             stream live changes until interrupted",
			},
			examples: []string{
				"$ localaction log --after 41 --limit 1",
				"42 2026-12-06T09:30:00.000Z put items " + exTask + "  cli:1c0e…#1",
				"more: localaction log --after 42",
				"$ localaction log --after 41 --limit 1 --json",
				`{"changes":[{"seq":42,"client_id":"cli:1c0e…","client_seq":1,"created_at":"2026-12-06T09:30:00.000Z","command":{"id":"` + exTask + `","op":"put","table":"items","values":{"…":"…"}},"rows":[{"table":"items","id":"` + exTask + `","row":{"…":"…"}}]}],"cursor":42,"more":true}`,
				"$ localaction log --follow --json",
				`{"seq":43,"client_id":"…","client_seq":1,"command":{"…":"…"},"rows":[…],"created_at":"…"}`,
			},
		},
		{
			path:    "conflict",
			summary: "list conflict-rule resolutions",
			about: `localaction conflict ls [--all]

Lists conflict rows (contract §7): each records a write the server changed or dropped, with the
rule id, the command as sent, and the values that did not survive (detail). Dismiss one with
"localaction rm <conflict id>"; --all includes dismissed ones.`,
			flags: []string{
				"--all                include dismissed conflicts",
			},
			examples: []string{
				"$ localaction conflict ls",
				`c57-0  placement_trashed  put items 7a1b2c3d-…  seq 57  {"parent_id":"` + exParent + `"}`,
				"$ localaction conflict ls --json",
				`[{"client_id":"cli:…","client_seq":1,"command":{"…":"…"},"created_at":"…","deleted_at":null,"detail":{"parent_id":"` + exParent + `"},"id":"c57-0","op":"put","row_id":"7a1b2c3d-…","row_table":"items","rule":"placement_trashed","seq":57,"updated_at":"…"}]`,
			},
		},
		{
			path:    "query",
			summary: "run read-only SQL",
			about: `localaction query <sql> [args…]
localaction query - [args…]

Runs one read-only SQL statement against the server's database; - reads the SQL from stdin.
Arguments bind to ? placeholders: a JSON number, true, false, null, or "quoted string" binds as
that value, anything else as text. Writes (INSERT, UPDATE, DELETE, DROP, ATTACH, pragma
assignments) fail with read_only, exit 4. Human output is tab-separated with a header line
(NULL for null); --json prints {"columns":[…],"rows":[[…]]}. JSON columns come back as text.`,
			examples: []string{
				`$ localaction query "SELECT id, title FROM items WHERE status = ? LIMIT 1" open`,
				"id\ttitle",
				exTask + "\tPaint the hall",
				`$ echo "SELECT count(*) AS n FROM items" | localaction query - --json`,
				`{"columns":["n"],"rows":[[12]]}`,
			},
		},
		{
			path:    "schema",
			summary: "show tables, columns, enums, and the schema version",
			about: `localaction schema

--json prints {"schema_version":N,"tables":[{"name","columns":[{"name","type","nullable"}]}],
"enums":{…}}.`,
			examples: []string{
				"$ localaction schema --json",
				`{"enums":{"color":["purple","…"],"status":["open","backlog","done"],"…":["…"]},"schema_version":` + version + `,"tables":[{"name":"areas","columns":[{"name":"id","type":"TEXT","nullable":false},"…"]},"…"]}`,
			},
		},
		{
			path:    "export",
			summary: "export the whole database as one JSON document",
			about: `localaction export

Prints the whole database as one JSON document, read in one transaction. "tables" holds every
row of every synced table (areas, items, people, views, conflicts), deleted rows included, with
JSON columns as JSON values; "changes" is the change log the server still keeps, oldest first
(once trimmed it starts above seq 1), each change as "localaction log --json" prints it;
"cursor" is the latest seq, the state the rows are at; "schema_version" is the schema the rows
follow, "server_id" names the server, and "exported_at" is the server time of the export.
Nothing reaches stdout until the whole response arrived as valid JSON, so a failed export prints
nothing. --json only changes how errors print.`,
			examples: []string{
				"$ localaction export > localaction.json",
				"$ localaction export | jq '.tables.items | length'",
				"12",
				"$ localaction export",
				`{"schema_version":` + version + `,"server_id":"…","exported_at":"2026-12-07T17:00:00.000Z","cursor":42,"tables":{"areas":[{"id":"` + exArea + `","name":"Home","…":"…"}],"items":[` + exTaskRow + `],"people":[],"views":[{"…":"…"}],"conflicts":[]},"changes":[{"seq":1,"client_id":"cli:1c0e…","client_seq":1,"created_at":"2026-12-06T09:00:00.000Z","command":{"id":"` + exArea + `","op":"put","table":"areas","values":{"…":"…"}},"rows":[{"table":"areas","id":"` + exArea + `","row":{"…":"…"}}]},"…"]}`,
			},
		},
		{
			path:    "serve",
			summary: "run the server (--addr HOST:PORT, --db PATH, --token T)",
			about: `localaction serve [--addr HOST:PORT] [--db PATH] [--token T]

Serves the API and the web app. --addr defaults to ` + DefaultAddr + ` (port 0 picks a free one); --db
defaults to <data dir>/localaction.sqlite with <data dir> = $XDG_DATA_HOME/localaction or
~/.local/share/localaction; the token is --token, else $LOCALACTION_TOKEN, else <db dir>/token
(created on first start). stdout line 1 is "listening <base URL>", line 2
"open <base URL>#token=<token>"; logs go to stderr. Agents and tests always pass a throwaway --db,
a --token, and an explicit free port.`,
			examples: []string{
				"$ localaction serve --addr 127.0.0.1:0 --db /tmp/la-test/db.sqlite --token secret",
				"listening http://127.0.0.1:43117/",
				"open http://127.0.0.1:43117/#token=secret",
			},
		},
		{
			path:     "version",
			summary:  "print the version",
			about:    "localaction version",
			examples: []string{"$ localaction version", "localaction v0.0.0-20261206093000-1946a9f2c3d4"},
		},
		{
			path:     "help",
			summary:  "this help; `help <verb>` or `<verb> --help` for one verb",
			about:    "localaction help [verb]",
			examples: []string{"$ localaction help mv", "$ localaction mv --help"},
		},
	}
}

func statusEntry(verb, status, summary string) helpEntry {
	return helpEntry{
		path:    verb,
		summary: summary,
		about: fmt.Sprintf(`localaction %s <id>…

Sets status %s on each task (one patch per id). Children keep their own status; a done parent
hides them in "ls" until it is reopened.`, verb, status),
		examples: []string{
			fmt.Sprintf("$ localaction %s 3f2a9c1e 5e6f7a8b", verb),
			"updated task " + exTask + ": Paint the hall",
			"updated task " + exParent + ": Renovate",
			fmt.Sprintf("$ localaction %s 3f2a9c1e --json", verb),
			`{"ok":true,"results":[{"id":"` + exTask + `","seq":17,"duplicate":false,"row":{"status":"` + status + `","…":"…"},"conflicts":[]}]}`,
		},
	}
}

func helpFor(verb string) *helpEntry {
	for _, e := range helpEntries() {
		if e.path == verb {
			return &e
		}
	}
	return nil
}

// overviewHelp is `localaction help`.
func overviewHelp() string {
	var b strings.Builder
	b.WriteString(`localaction — LocalAction server and command-line client

usage: localaction [global flags] <verb> [args] [flags]

Client verbs talk to a running server over HTTP (never to the database file) and never prompt.
Flags may appear anywhere after the verb; "--" ends flags.

Verbs:
`)
	for _, c := range commands() {
		fmt.Fprintf(&b, "  %-26s %s\n", strings.TrimSpace(c.path+" "+c.args), c.summary)
	}
	for _, v := range []string{"serve", "version", "help [verb]"} {
		fmt.Fprintf(&b, "  %-26s %s\n", v, helpFor(strings.Fields(v)[0]).summary)
	}
	b.WriteString(`
Global flags (client verbs):
  --server URL           server base URL (env LOCALACTION_SERVER, default ` + defaultServer + `)
  --token T              bearer token (env LOCALACTION_TOKEN, else <data dir>/token)
  --json                 one JSON document on stdout; errors as JSON on stderr
  --idempotency-key K    (write verbs) apply the invocation at most once
  -h, --help             help for the verb

Ids: a full id or a unique prefix of at least 6 characters, in any table. Human output shows
short prefixes; --json shows full ids. Dates D: YYYY-MM-DD, today, tomorrow, +N (days from today,
local time).

Writes (add, set, mv, done, reopen, rm, restore) print one line per command, or with --json
  {"ok":bool,"results":[{"id","seq","duplicate","row","conflicts":[conflict rows]}]}
"row" is the row after the write, null when the command changed nothing; "ok" is false when the
exit code is not 0. With --idempotency-key K a re-run of the same invocation sends nothing and
reports the first run's results with "duplicate": true; K with different arguments fails with
seq_reused (exit 4).

Errors go to stderr: "localaction: <message>", or with --json {"error":{"code","message"}}.

Exit codes:
  0  success, including no-op deletes, restores, and moves
  1  internal or unexpected error (internal)
  2  usage error: bad verb, flag, or argument (usage)
  3  id not found or prefix ambiguous (not_found, ambiguous_id)
  4  rejected by the server (reject codes such as bad_value, seq_reused; bad_request, read_only,
     query_error)
  5  applied, but a conflict rule changed the outcome (the rule id, e.g. placement_trashed)
  6  unauthorized: missing or wrong token (unauthorized)
  7  server unreachable (unavailable)

Examples:
  $ localaction add task "Call the plumber" --date tomorrow --json
  $ localaction ls --area 0b6c1d2e
  $ localaction mv 3f2a9c1e --parent 5e6f7a8b --first
  $ localaction done 3f2a9c1e --idempotency-key close-3f2a9c1e

Run "localaction help <verb>" for flags, examples, and JSON output shapes.
`)
	return b.String()
}

// verbHelp is `help <verb>` and `<verb> --help`.
func verbHelp(verb string) string {
	e := helpFor(verb)
	if e == nil {
		return overviewHelp()
	}
	var b strings.Builder
	fmt.Fprintf(&b, "localaction %s — %s\n\n%s\n", verb, e.summary, e.about)
	if len(e.flags) > 0 {
		b.WriteString("\nFlags:\n")
		for _, f := range e.flags {
			fmt.Fprintf(&b, "  %s\n", f)
		}
	}
	if c := firstCommand(verb); c != nil {
		b.WriteString("\nGlobal flags: --server URL, --token T, --json")
		if c.write {
			b.WriteString(", --idempotency-key K")
		}
		b.WriteString(` (see "localaction help").` + "\n")
	}
	b.WriteString("\nExamples:\n")
	for _, ex := range e.examples {
		fmt.Fprintf(&b, "  %s\n", ex)
	}
	return b.String()
}

func firstCommand(verb string) *command {
	for _, c := range commands() {
		if strings.Fields(c.path)[0] == verb {
			return c
		}
	}
	return nil
}

func runHelp(env *Env, jsonOut bool, args []string) int {
	var words []string
	for _, a := range args {
		if !strings.HasPrefix(a, "-") {
			words = append(words, a)
		}
	}
	switch len(words) {
	case 0:
		fmt.Fprint(env.Stdout, overviewHelp())
		return exitOK
	case 1, 2:
		if helpFor(words[0]) == nil {
			return report(env, jsonOut, usageErr("no help for %q; verbs: %s", words[0], strings.Join(verbNames(), ", ")))
		}
		if _, rest := findCommand(words[0], words[1:]); len(rest) > 0 {
			return report(env, jsonOut, usageErr("no help for %q", strings.Join(words, " ")))
		}
		fmt.Fprint(env.Stdout, verbHelp(words[0]))
		return exitOK
	}
	return report(env, jsonOut, usageErr("help takes at most a verb and its form"))
}
