package cli

import (
	"bytes"
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/nibblebot/localaction/internal/apiclient"
	"github.com/nibblebot/localaction/internal/contract"
)

// itemFilter selects items for ls (contract §12) with the view semantics of contract §9: items in
// Trash never match, and a done or backlog ancestor hides its subtree unless that status is
// allowed.
type itemFilter struct {
	area     string
	inbox    bool
	parent   string
	statuses []string // nil = every status
	assignee string
	from, to string
}

var itemFilterFlags = []string{"area", "inbox", "parent", "status", "assignee", "date-from", "date-to"}

func (c *call) itemFilter(st *state) (itemFilter, error) {
	f := itemFilter{statuses: []string{"open"}}
	where, err := c.p.exclusive("area", "inbox", "parent")
	if err != nil {
		return f, err
	}
	switch where {
	case "area":
		t, err := st.resolveIn(c.p.get("area"), "--area", "area")
		if err != nil {
			return f, err
		}
		f.area = t.id
	case "inbox":
		f.inbox = true
	case "parent":
		t, err := st.resolveIn(c.p.get("parent"), "--parent", "task")
		if err != nil {
			return f, err
		}
		f.parent = t.id
	}
	if _, err := c.p.exclusive("status", "all"); err != nil {
		return f, err
	}
	switch {
	case c.p.has("all"):
		f.statuses = nil
	case c.p.has("status"):
		f.statuses = strings.Split(c.p.get("status"), ",")
		for _, s := range f.statuses {
			if !contract.InEnum("status", s) {
				return f, usageErr("--status %q: want a comma-separated list of %s", c.p.get("status"),
					strings.Join(contract.Enum("status"), ", "))
			}
		}
	}
	if c.p.has("assignee") {
		t, err := st.resolveIn(c.p.get("assignee"), "--assignee", "person")
		if err != nil {
			return f, err
		}
		f.assignee = t.id
	}
	if c.p.has("date-from") {
		if f.from, err = parseDay("date-from", c.p.get("date-from")); err != nil {
			return f, err
		}
	}
	if c.p.has("date-to") {
		if f.to, err = parseDay("date-to", c.p.get("date-to")); err != nil {
			return f, err
		}
	}
	return f, nil
}

func (s *state) matches(item row, f itemFilter) bool {
	if s.inTrash("items", item) {
		return false
	}
	if f.statuses != nil {
		if !slices.Contains(f.statuses, str(item, "status")) {
			return false
		}
		for _, a := range s.ancestors(item) {
			if st := str(a, "status"); st != "open" && !slices.Contains(f.statuses, st) {
				return false
			}
		}
	}
	if f.assignee != "" && str(item, "assignee_id") != f.assignee {
		return false
	}
	if f.from != "" || f.to != "" {
		d := str(item, "date")
		if d == "" || (f.from != "" && d < f.from) || (f.to != "" && d > f.to) {
			return false
		}
	}
	return true
}

// line is one displayed item and its outline depth.
type line struct {
	r     row
	depth int
}

// group is a top-level partition of the outline: an area, the Inbox (area nil), or, under
// --parent, the parent's subtree (headed false).
type group struct {
	area   row
	headed bool
	lines  []line
}

// outline lists the matching items by group (Inbox, then areas in outline order: each top-level
// area followed by its sub-areas) in outline order.
// A matching item nests under its nearest displayed ancestor; one without becomes top-level.
func (s *state) outline(f itemFilter) []group {
	var groups []group
	var walk func(g *group, list []row, depth int)
	walk = func(g *group, list []row, depth int) {
		for _, r := range list {
			if deleted(r) {
				continue // its subtree is in Trash with it
			}
			next := depth
			if s.matches(r, f) {
				g.lines = append(g.lines, line{r, depth})
				next++
			}
			walk(g, s.kids[str(r, "id")], next)
		}
	}
	if f.parent != "" {
		g := group{}
		walk(&g, s.kids[f.parent], 0)
		return []group{g}
	}
	if f.area == "" {
		g := group{headed: true}
		walk(&g, s.roots[""], 0)
		groups = append(groups, g)
	}
	if !f.inbox {
		for _, a := range s.areaOutline() {
			// --area X lists X and its sub-areas, each its own group.
			if !deleted(a) && (f.area == "" || str(a, "id") == f.area || str(a, "parent_id") == f.area) {
				g := group{area: a, headed: true}
				walk(&g, s.roots[str(a, "id")], 0)
				groups = append(groups, g)
			}
		}
	}
	return groups
}

var statusBox = map[string]string{"open": "[ ]", "backlog": "[-]", "done": "[x]"}

// itemLine is an item's human line: short id, status box, title, date, assignee.
func (s *state) itemLine(r row) string {
	var b strings.Builder
	b.WriteString(s.short(str(r, "id")) + " " + statusBox[str(r, "status")] + " ")
	b.WriteString(cmp.Or(str(r, "title"), "(untitled)"))
	if d := str(r, "date"); d != "" {
		b.WriteString("  " + d)
	}
	if p := str(r, "assignee_id"); p != "" {
		b.WriteString("  @" + cmp.Or(str(s.rows["people"][p], "name"), p))
	}
	return b.String()
}

func runLs(c *call) error {
	if err := c.argCount(0, 1); err != nil {
		return err
	}
	typ := ""
	if len(c.args) == 1 {
		typ = c.args[0]
	}
	switch typ {
	case "", "areas", "tasks", "people", "views", "trash":
	default:
		return usageErr("ls %q: want areas, tasks, people, views, or trash", typ)
	}
	flat := typ == "tasks"
	if typ != "" && !flat {
		for _, f := range itemFilterFlags {
			if c.p.has(f) {
				return usageErr("ls %s does not take --%s", typ, f)
			}
		}
		if typ == "trash" && c.p.has("all") {
			return usageErr("ls trash does not take --all")
		}
	}
	st, err := c.state()
	if err != nil {
		return err
	}
	switch typ {
	case "areas", "people", "views":
		return c.lsTable(st, typ)
	case "trash":
		return c.lsTrash(st)
	}
	f, err := c.itemFilter(st)
	if err != nil {
		return err
	}
	groups := st.outline(f)
	if c.json {
		rows := []row{}
		for _, g := range groups {
			for _, l := range g.lines {
				rows = append(rows, l.r)
			}
		}
		return c.emit(rows)
	}
	for _, g := range groups {
		if len(g.lines) == 0 {
			continue
		}
		switch {
		case g.headed && g.area == nil:
			c.printf("Inbox\n")
		case g.headed:
			c.printf("%s  %s\n", st.areaTitle(g.area), st.short(str(g.area, "id")))
		}
		indent := 0
		if g.headed {
			indent = 1
		}
		for _, l := range g.lines {
			depth := l.depth
			if flat {
				depth = 0 // flat list
			}
			c.printf("%s%s\n", strings.Repeat("  ", indent+depth), st.itemLine(l.r))
		}
	}
	return nil
}

// areaLine is an area's human line: short id, name, colour, icon.
func (s *state) areaLine(a row) string {
	line := s.short(str(a, "id")) + "  " + cmp.Or(str(a, "name"), "(unnamed)")
	if col := str(a, "color"); col != "" {
		line += "  (" + col + ")"
	}
	if icon := str(a, "icon"); icon != "" {
		line += "  [" + icon + "]"
	}
	return line
}

// lsTable lists areas (outline order: each top-level area by position, then its sub-areas, indented
// in human output), views (by position), or people (by name); rows in Trash only with --all.
func (c *call) lsTable(st *state, table string) error {
	var all []row
	switch table {
	case "areas":
		all = st.areaOutline()
	case "people":
		for _, r := range st.rows[table] {
			all = append(all, r)
		}
		slices.SortFunc(all, func(a, b row) int {
			return cmp.Or(strings.Compare(str(a, "name"), str(b, "name")), strings.Compare(str(a, "id"), str(b, "id")))
		})
	default:
		for _, r := range st.rows[table] {
			all = append(all, r)
		}
		slices.SortFunc(all, byPosition)
	}
	rows := []row{}
	for _, r := range all {
		if c.p.has("all") || !st.inTrash(table, r) {
			rows = append(rows, r)
		}
	}
	if c.json {
		return c.emit(rows)
	}
	for _, r := range rows {
		id := st.short(str(r, "id"))
		switch table {
		case "areas":
			if str(r, "parent_id") != "" {
				c.printf("  ")
			}
			c.printf("%s", st.areaLine(r))
		case "people":
			c.printf("%s  %s", id, cmp.Or(str(r, "name"), "(unnamed)"))
		case "views":
			scope, _ := json.Marshal(r["scope"])
			filter, _ := json.Marshal(r["filter"])
			c.printf("%s  %s  scope=%s filter=%s group_by=%s sort=%s", id, str(r, "name"), scope, filter,
				str(r, "group_by"), str(r, "sort"))
		}
		if st.inTrash(table, r) {
			c.printf("  (in Trash)")
		}
		c.printf("\n")
	}
	return nil
}

// trashEntry is one row of `ls trash`: rows from several tables, so each names its table.
type trashEntry struct {
	Table string `json:"table"`
	ID    string `json:"id"`
	Row   row    `json:"row"`
}

// lsTrash lists deleted areas, items, and people, most recently deleted first (contract §9).
func (c *call) lsTrash(st *state) error {
	entries := []trashEntry{}
	for _, t := range []string{"areas", "items", "people"} {
		for id, r := range st.rows[t] {
			if deleted(r) {
				entries = append(entries, trashEntry{t, id, r})
			}
		}
	}
	slices.SortFunc(entries, func(a, b trashEntry) int {
		return cmp.Or(strings.Compare(str(b.Row, "deleted_at"), str(a.Row, "deleted_at")), strings.Compare(a.ID, b.ID))
	})
	if c.json {
		return c.emit(entries)
	}
	for _, e := range entries {
		c.printf("%s  %s  %s  deleted %s\n", st.short(e.ID), singular(e.Table),
			cmp.Or(label(e.Row), "(untitled)"), str(e.Row, "deleted_at"))
	}
	return nil
}

func runShow(c *call) error {
	if err := c.argCount(1, 1); err != nil {
		return err
	}
	st, err := c.state()
	if err != nil {
		return err
	}
	t, err := st.resolve(c.args[0])
	if err != nil {
		return err
	}
	out := map[string]any{"table": t.table, "row": t.row}
	var section string
	var related, subAreas []row
	switch t.table {
	case "items":
		section = "children"
		for _, k := range st.kids[t.id] {
			if !deleted(k) {
				related = append(related, k)
			}
		}
	case "areas":
		// contents are the area's own root items; its sub-areas are listed apart, and ls --area is
		// where their items join.
		section = "contents"
		for _, r := range st.roots[t.id] {
			if !deleted(r) {
				related = append(related, r)
			}
		}
		subAreas = st.liveAreas(t.id, "")
		out["sub_areas"] = append([]row{}, subAreas...)
	case "people":
		section = "assigned"
		for _, g := range st.outline(itemFilter{assignee: t.id}) {
			for _, l := range g.lines {
				related = append(related, l.r)
			}
		}
	}
	if section != "" {
		out[section] = append([]row{}, related...)
	}
	if c.json {
		return c.emit(out)
	}
	c.printf("%s %s", singular(t.table), t.id)
	if st.inTrash(t.table, t.row) {
		c.printf("  (in Trash)")
	}
	c.printf("\n")
	for _, col := range columnOrder(t.row) {
		v := t.row[col]
		switch v := v.(type) {
		case nil:
			c.printf("%s: null\n", col)
		case string:
			if col == "avatar" {
				// A photo is a long data URL; its media type and size say enough.
				media, _, _ := strings.Cut(strings.TrimPrefix(v, "data:"), ";")
				c.printf("%s: %s, %d characters\n", col, media, len(v))
				continue
			}
			if strings.Contains(v, "\n") {
				c.printf("%s: |\n", col)
				for l := range strings.Lines(v) {
					c.printf("  %s", l)
				}
				if !strings.HasSuffix(v, "\n") {
					c.printf("\n")
				}
				continue
			}
			if v == "" {
				v = `""`
			}
			c.printf("%s: %s\n", col, v)
		default:
			data, _ := json.Marshal(v)
			c.printf("%s: %s\n", col, data)
		}
	}
	if len(subAreas) > 0 {
		c.printf("sub_areas:\n")
		for _, a := range subAreas {
			c.printf("  %s\n", st.areaLine(a))
		}
	}
	if section != "" {
		c.printf("%s:\n", section)
		for _, r := range related {
			c.printf("  %s\n", st.itemLine(r))
		}
	}
	return nil
}

var preferredColumns = []string{"id", "title", "name", "status", "date", "assignee_id", "area_id",
	"parent_id", "position", "color", "icon", "rule", "op", "row_table", "row_id", "seq", "client_id", "client_seq",
	"scope", "filter", "group_by", "sort", "body", "command", "detail", "created_at", "updated_at",
	"completed_at", "deleted_at"}

// columnOrder lists a row's columns: the usual reading order, then any others alphabetically.
func columnOrder(r row) []string {
	var out []string
	for _, c := range preferredColumns {
		if _, ok := r[c]; ok {
			out = append(out, c)
		}
	}
	var rest []string
	for c := range r {
		if !slices.Contains(out, c) {
			rest = append(rest, c)
		}
	}
	slices.Sort(rest)
	return append(out, rest...)
}

// changeLine is a change's human line: seq, time, the command, its client, and any conflicts.
func changeLine(data []byte) string {
	ch, err := apiclient.ParseChange(data)
	if err != nil {
		return string(data)
	}
	line := fmt.Sprintf("%d %s %v %v %v  %s#%d", ch.Seq, ch.CreatedAt, ch.Command["op"], ch.Command["table"],
		ch.Command["id"], ch.ClientID, ch.ClientSeq)
	var rules []string
	for _, rc := range ch.Rows {
		if rc.Table == "conflicts" {
			rules = append(rules, str(rc.Row, "rule"))
		}
	}
	if len(rules) > 0 {
		line += "  conflicts: " + strings.Join(rules, ", ")
	}
	return line
}

const (
	feedIdle      = 45 * time.Second // contract §5: three missed pings
	feedRetries   = 5
	feedRetryWait = time.Second
)

func runLog(c *call) error {
	if err := c.argCount(0, 0); err != nil {
		return err
	}
	var after int64
	if c.p.has("after") {
		n, err := strconv.ParseInt(c.p.get("after"), 10, 64)
		if err != nil || n < 0 {
			return usageErr("--after %q: want a change seq >= 0", c.p.get("after"))
		}
		after = n
	}
	limit := 100
	if c.p.has("limit") {
		if c.p.has("follow") {
			return usageErr("--limit pages the log; it cannot be combined with --follow")
		}
		n, err := strconv.Atoi(c.p.get("limit"))
		if err != nil || n < 1 || n > 1000 {
			return usageErr("--limit %q: want 1-1000", c.p.get("limit"))
		}
		limit = n
	}
	api, err := c.client()
	if err != nil {
		return err
	}
	if c.p.has("follow") {
		return c.follow(api, after)
	}
	page, err := api.Changes(c.ctx, after, limit)
	if err != nil {
		return err
	}
	if page.Changes == nil {
		page.Changes = []json.RawMessage{}
	}
	if c.json {
		return c.emit(page)
	}
	for _, ch := range page.Changes {
		c.printf("%s\n", changeLine(ch))
	}
	if page.More {
		c.printf("more: localaction log --after %d\n", page.Cursor)
	}
	return nil
}

// follow prints changes from the live feed until interrupted, reconnecting from its cursor when
// the stream drops (contract §5 client obligations).
func (c *call) follow(api *apiclient.Client, cursor int64) error {
	connected := false
	failures := 0
	for {
		err := api.Stream(c.ctx, cursor, feedIdle, func(ev apiclient.Event) error {
			switch ev.Name {
			case "hello":
				connected, failures = true, 0
			case "change":
				ch, err := apiclient.ParseChange(ev.Data)
				if err != nil {
					return err
				}
				if c.json {
					if err := c.emitRaw(ev.Data); err != nil {
						return err
					}
				} else {
					c.printf("%s\n", changeLine(ev.Data))
				}
				cursor = ch.Seq
			case "reset":
				var r struct{ Reason string }
				_ = json.Unmarshal(ev.Data, &r)
				return &cliError{code: "bad_request", exit: exitReject,
					message: fmt.Sprintf("change feed reset (%s): cursor %d is outside the server's log", r.Reason, cursor)}
			}
			return nil
		})
		if c.ctx.Err() != nil {
			return nil // interrupted: following ends normally
		}
		_, unreachable := errors.AsType[*apiclient.UnreachableError](err)
		switch {
		case err != nil && !unreachable && !errors.Is(err, apiclient.ErrStreamIdle):
			return err
		case !connected && err != nil:
			return err
		}
		failures++
		if failures > feedRetries {
			if err == nil {
				err = &apiclient.UnreachableError{URL: api.Base(), Err: errors.New("change stream keeps closing")}
			}
			return err
		}
		select {
		case <-c.ctx.Done():
			return nil
		case <-time.After(feedRetryWait * time.Duration(failures)):
		}
	}
}

func runConflictLs(c *call) error {
	if err := c.argCount(0, 0); err != nil {
		return err
	}
	st, err := c.state()
	if err != nil {
		return err
	}
	rows := []row{}
	for _, r := range st.rows["conflicts"] {
		if c.p.has("all") || !deleted(r) {
			rows = append(rows, r)
		}
	}
	slices.SortFunc(rows, func(a, b row) int {
		return cmp.Or(cmp.Compare(num(a, "seq"), num(b, "seq")), strings.Compare(str(a, "id"), str(b, "id")))
	})
	if c.json {
		return c.emit(rows)
	}
	for _, r := range rows {
		detail, _ := json.Marshal(r["detail"])
		c.printf("%s  %s  %s %s %s  seq %v  %s", str(r, "id"), str(r, "rule"), str(r, "op"), str(r, "row_table"),
			str(r, "row_id"), r["seq"], detail)
		if deleted(r) {
			c.printf("  (dismissed)")
		}
		c.printf("\n")
	}
	return nil
}

func runQuery(c *call) error {
	if err := c.argCount(1, -1); err != nil {
		return err
	}
	sql := c.args[0]
	if sql == "-" {
		var err error
		if sql, err = c.readStdin("query -"); err != nil {
			return err
		}
	}
	args := make([]any, len(c.args)-1)
	for i, a := range c.args[1:] {
		args[i] = queryArg(a)
	}
	api, err := c.client()
	if err != nil {
		return err
	}
	res, raw, err := api.Query(c.ctx, sql, args)
	if err != nil {
		return err
	}
	if c.json {
		return c.emitRaw(raw)
	}
	c.printf("%s\n", strings.Join(res.Columns, "\t"))
	for _, r := range res.Rows {
		cells := make([]string, len(r))
		for i, v := range r {
			switch v := v.(type) {
			case nil:
				cells[i] = "NULL"
			case string:
				cells[i] = strings.NewReplacer("\\", `\\`, "\t", `\t`, "\n", `\n`, "\r", `\r`).Replace(v)
			default:
				cells[i] = fmt.Sprint(v)
			}
		}
		c.printf("%s\n", strings.Join(cells, "\t"))
	}
	return nil
}

// queryArg sends an argument that is a JSON number, boolean, null, or quoted string as that
// value, and anything else as text.
func queryArg(a string) any {
	dec := json.NewDecoder(strings.NewReader(a))
	dec.UseNumber()
	var v any
	if err := dec.Decode(&v); err != nil || dec.More() {
		return a
	}
	switch v.(type) {
	case nil, bool, json.Number, string:
		return v
	}
	return a
}

func runSchema(c *call) error {
	if err := c.argCount(0, 0); err != nil {
		return err
	}
	api, err := c.client()
	if err != nil {
		return err
	}
	raw, err := api.Schema(c.ctx)
	if err != nil {
		return err
	}
	if c.json {
		return c.emitRaw(raw)
	}
	var sch struct {
		SchemaVersion int `json:"schema_version"`
		Tables        []struct {
			Name    string `json:"name"`
			Columns []struct {
				Name     string `json:"name"`
				Type     string `json:"type"`
				Nullable bool   `json:"nullable"`
			} `json:"columns"`
		} `json:"tables"`
		Enums map[string][]string `json:"enums"`
	}
	if err := json.NewDecoder(bytes.NewReader(raw)).Decode(&sch); err != nil {
		return fmt.Errorf("unexpected schema response: %w", err)
	}
	c.printf("schema_version %d\n", sch.SchemaVersion)
	for _, t := range sch.Tables {
		c.printf("%s\n", t.Name)
		for _, col := range t.Columns {
			null := " NOT NULL"
			if col.Nullable {
				null = ""
			}
			c.printf("  %s %s%s\n", col.Name, col.Type, null)
		}
	}
	c.printf("enums\n")
	for _, name := range slices.Sorted(maps.Keys(sch.Enums)) {
		c.printf("  %s: %s\n", name, strings.Join(sch.Enums[name], ", "))
	}
	return nil
}

// runExport prints the export document exactly as the server sent it, and only once the whole
// response arrived as valid JSON: a failed export writes nothing to stdout.
func runExport(c *call) error {
	if err := c.argCount(0, 0); err != nil {
		return err
	}
	api, err := c.client()
	if err != nil {
		return err
	}
	raw, err := api.Export(c.ctx)
	if err != nil {
		return err
	}
	if !json.Valid(raw) {
		return errors.New("unexpected export response from server: not valid JSON")
	}
	return c.emitRaw(raw)
}
