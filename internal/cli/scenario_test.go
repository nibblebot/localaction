package cli

import (
	"bufio"
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	commandpkg "github.com/nibblebot/localaction/internal/command"
	"github.com/nibblebot/localaction/internal/contract"
)

// scenario drives one server through the CLI binary and records which contract actions each
// invocation exercises.
type scenario struct {
	t    *testing.T
	srv  *testServer
	used map[string][][]string
}

// run runs the binary against the scenario's server; tag lists the contract action ids the
// invocation exercises, comma-separated.
func (sc *scenario) run(tag, stdin string, args ...string) res {
	sc.t.Helper()
	if tag != "" {
		for _, id := range strings.Split(tag, ",") {
			sc.used[id] = append(sc.used[id], args)
		}
	}
	return cliIn(sc.t, sc.srv.home, stdin, sc.srv.env(), args...)
}

// writeIn runs a write verb with --json and requires success: exit 0, "ok": true, nothing on stderr.
func (sc *scenario) writeIn(tag, stdin string, args ...string) []result {
	sc.t.Helper()
	r := sc.run(tag, stdin, append(args, "--json")...)
	if r.code != 0 || r.stderr != "" {
		sc.t.Fatalf("want exit 0 and no stderr\n%s", r)
	}
	var doc writeDoc
	decodeStrict(sc.t, r, r.stdout, &doc)
	if doc.OK == nil || !*doc.OK || doc.Results == nil {
		sc.t.Fatalf("want ok true with results\n%s", r)
	}
	for _, res := range doc.Results {
		if res.ID == "" || res.Seq <= 0 || res.Conflicts == nil || len(res.Conflicts) != 0 {
			sc.t.Fatalf("result %+v\n%s", res, r)
		}
	}
	return doc.Results
}

func (sc *scenario) write(tag string, args ...string) []result {
	sc.t.Helper()
	return sc.writeIn(tag, "", args...)
}

// one is write for an invocation that sends one command and writes its row.
func (sc *scenario) one(tag string, args ...string) result {
	sc.t.Helper()
	return sc.oneIn(tag, "", args...)
}

func (sc *scenario) oneIn(tag, stdin string, args ...string) result {
	sc.t.Helper()
	rs := sc.writeIn(tag, stdin, args...)
	if len(rs) != 1 || rs[0].Row == nil || rs[0].Duplicate || sv(rs[0].Row["id"]) != rs[0].ID {
		sc.t.Fatalf("want one fresh result with its row: %+v (%v)", rs, args)
	}
	return rs[0]
}

// read runs a read verb with --json and decodes stdout into v.
func (sc *scenario) read(tag string, v any, args ...string) {
	sc.t.Helper()
	r := sc.run(tag, "", append(args, "--json")...)
	if r.code != 0 || r.stderr != "" {
		sc.t.Fatalf("want exit 0 and no stderr\n%s", r)
	}
	decodeStrict(sc.t, r, r.stdout, v)
}

// fail runs with --json and requires the exit code and the error code on stderr.
func (sc *scenario) fail(tag string, exit int, code string, args ...string) res {
	sc.t.Helper()
	r := sc.run(tag, "", append(args, "--json")...)
	if r.code != exit {
		sc.t.Fatalf("want exit %d\n%s", exit, r)
	}
	if got := errorCode(sc.t, r); got != code {
		sc.t.Fatalf("want error code %q, got %q\n%s", code, got, r)
	}
	return r
}

type shown struct {
	Table    string `json:"table"`
	Row      M      `json:"row"`
	Children []M    `json:"children"`
	SubAreas []M    `json:"sub_areas"`
	Contents []M    `json:"contents"`
	Assigned []M    `json:"assigned"`
}

func (sc *scenario) show(tag, id string) shown {
	sc.t.Helper()
	var out shown
	sc.read(tag, &out, "show", id)
	return out
}

func labels(rows []M) []string {
	out := []string{}
	for _, r := range rows {
		if t, ok := r["title"].(string); ok {
			out = append(out, t)
		} else {
			out = append(out, sv(r["name"]))
		}
	}
	return out
}

// areaTree lists `ls areas` in outline order as "Name" for a top-level area and "Parent/Name" for
// a sub-area.
func (sc *scenario) areaTree() []string {
	sc.t.Helper()
	var rows []M
	sc.read("", &rows, "ls", "areas")
	names := map[string]string{}
	for _, r := range rows {
		names[sv(r["id"])] = sv(r["name"])
	}
	out := []string{}
	for _, r := range rows {
		if p := sv(r["parent_id"]); p != "" {
			out = append(out, names[p]+"/"+sv(r["name"]))
		} else {
			out = append(out, sv(r["name"]))
		}
	}
	return out
}

func (sc *scenario) wantAreaTree(want ...string) {
	sc.t.Helper()
	if got := sc.areaTree(); !slices.Equal(got, want) {
		sc.t.Fatalf("areas in outline order: %q, want %q", got, want)
	}
}

// kids lists the titles of an item's children or an area's root items, in order.
func (sc *scenario) kids(id string) []string {
	sc.t.Helper()
	out := sc.show("", id)
	return labels(append(out.Children, out.Contents...))
}

func (sc *scenario) wantKids(id string, want ...string) {
	sc.t.Helper()
	if got := sc.kids(id); !slices.Equal(got, want) {
		sc.t.Fatalf("children of %s: %q, want %q", id, got, want)
	}
}

func wantRow(t *testing.T, r result, col string, want any) {
	t.Helper()
	if got := r.Row[col]; got != want {
		t.Fatalf("%s = %#v, want %#v (row %v)", col, got, want, r.Row)
	}
}

// count runs a COUNT query and returns the number.
func (sc *scenario) count(sql string, args ...string) int64 {
	sc.t.Helper()
	var q struct {
		Columns []string        `json:"columns"`
		Rows    [][]json.Number `json:"rows"`
	}
	sc.read("", &q, append([]string{"query", sql}, args...)...)
	n, err := q.Rows[0][0].Int64()
	if err != nil {
		sc.t.Fatal(err)
	}
	return n
}

// TestCLIScenario drives a real server through the CLI binary: every write verb and flag, the
// reads, idempotent retries, and every exit code, checking JSON output throughout.
func TestCLIScenario(t *testing.T) {
	srv := startServer(t)
	sc := &scenario{t: t, srv: srv, used: map[string][][]string{}}

	// Areas, a person, a root task, and nested tasks.
	home := sc.one("area.create", "add", "area", "Home", "--color", "blue", "--icon", "house")
	wantRow(t, home, "name", "Home")
	wantRow(t, home, "color", "blue")
	wantRow(t, home, "icon", "house")
	wantRow(t, home, "deleted_at", nil)
	work := sc.oneIn("area.create", "Desk things\n", "add", "area", "Work", "--body", "-")
	wantRow(t, work, "body", "Desk things\n")
	ann := sc.one("person.create", "add", "person", "Ann")
	wantRow(t, ann, "name", "Ann")
	reno := sc.one("task.create", "add", "task", "Renovate", "--area", home.ID[:8], "--date", "2026-12-24",
		"--assignee", ann.ID, "--body", "big job")
	for col, want := range map[string]any{"area_id": home.ID, "parent_id": nil,
		"date": "2026-12-24", "assignee_id": ann.ID, "body": "big job", "status": "open"} {
		wantRow(t, reno, col, want)
	}
	sand := sc.one("child.add", "add", "task", "Sand floor", "--parent", reno.ID)
	wantRow(t, sand, "parent_id", reno.ID)
	wantRow(t, sand, "area_id", nil)
	paint := sc.one("child.add", "add", "task", "Paint", "--parent", reno.ID)
	trim := sc.one("child.add", "add", "task", "Trim", "--parent", reno.ID)
	edges := sc.one("child.add", "add", "task", "Edges", "--parent", sand.ID)
	wantRow(t, edges, "parent_id", sand.ID)
	prep := sc.one("child.add,task.create", "add", "task", "Prep", "--before", sand.ID)
	wantRow(t, prep, "parent_id", reno.ID)
	sc.wantKids(reno.ID, "Prep", "Sand floor", "Paint", "Trim")
	sc.one("task.create", "add", "task", "Finish", "--parent", reno.ID, "--after", trim.ID)
	sc.wantKids(reno.ID, "Prep", "Sand floor", "Paint", "Trim", "Finish")
	call := sc.one("task.create", "add", "task", "Call the plumber")
	wantRow(t, call, "parent_id", nil)
	wantRow(t, call, "area_id", nil)
	someday := sc.oneIn("task.create", "line one\nline two\n", "add", "task", "Someday", "--status", "backlog", "--body", "-")
	wantRow(t, someday, "status", "backlog")
	wantRow(t, someday, "body", "line one\nline two\n")
	desk := sc.one("task.create", "add", "task", "Desk", "--area", work.ID, "--date", "today", "--assignee", ann.ID[:6])
	wantRow(t, desk, "area_id", work.ID)
	wantRow(t, desk, "date", today(0))
	wantRow(t, desk, "assignee_id", ann.ID)
	wantRow(t, sc.one("date.set", "set", desk.ID, "--date", "2026-01-15"), "date", "2026-01-15")
	big := sc.one("task.create", "add", "task", "Garden", "--status", "backlog")
	wantRow(t, big, "status", "backlog")
	wantRow(t, big, "area_id", nil)
	sc.one("task.create", "add", "task", "Solo")

	// Assign, date, rename, notes, colour.
	wantRow(t, sc.one("assignee.set", "set", paint.ID, "--assignee", ann.ID[:6]), "assignee_id", ann.ID)
	wantRow(t, sc.one("assignee.clear", "set", paint.ID, "--unassign"), "assignee_id", nil)
	wantRow(t, sc.one("date.set", "set", paint.ID, "--date", "tomorrow"), "date", today(1))
	wantRow(t, sc.one("date.set", "set", paint.ID, "--date", "+3"), "date", today(3))
	wantRow(t, sc.one("date.set", "set", paint.ID, "--date", "2027-01-31"), "date", "2027-01-31")
	wantRow(t, sc.one("date.clear", "set", paint.ID, "--no-date"), "date", nil)
	wantRow(t, sc.one("rename", "set", paint.ID, "--title", "Paint walls"), "title", "Paint walls")
	wantRow(t, sc.one("rename", "set", home.ID, "--name", "House"), "name", "House")
	wantRow(t, sc.one("rename", "set", ann.ID, "--title", "Ann B"), "name", "Ann B")
	wantRow(t, sc.oneIn("note.edit", "Two coats\nthen trim", "set", paint.ID, "--body", "-"), "body", "Two coats\nthen trim")
	wantRow(t, sc.one("note.edit", "set", home.ID, "--body", "Main house"), "body", "Main house")
	wantRow(t, sc.one("color.set", "set", home.ID, "--color", "green"), "color", "green")
	wantRow(t, sc.one("color.set", "set", home.ID, "--no-color"), "color", nil)
	wantRow(t, sc.one("icon.set", "set", home.ID, "--icon", "sparkles"), "icon", "sparkles")
	wantRow(t, sc.one("icon.set", "set", home.ID, "--no-icon"), "icon", nil)
	photo := filepath.Join(t.TempDir(), "ann.png")
	writePNG(t, photo, 300, 200)
	withPhoto := sc.one("avatar.set", "set", ann.ID, "--avatar", photo)
	if url, _ := withPhoto.Row["avatar"].(string); !commandpkg.ValidAvatar(url) || !strings.HasPrefix(url, "data:image/jpeg;base64,") {
		t.Fatalf("avatar.set: avatar %.40q", url)
	}
	if r := sc.run("", "", "show", ann.ID); r.code != 0 || !strings.Contains(r.stdout, "\navatar: image/jpeg, ") ||
		strings.Contains(r.stdout, "base64") {
		t.Fatalf("show prints the photo whole or not at all\n%s", r)
	}
	wantRow(t, sc.one("avatar.clear", "set", ann.ID, "--no-avatar"), "avatar", nil)
	sc.fail("", exitUsage, "usage", "set", home.ID, "--avatar", photo)
	sc.fail("", exitUsage, "usage", "set", ann.ID, "--avatar", filepath.Join(t.TempDir(), "missing.png"))
	sc.fail("", exitUsage, "usage", "set", ann.ID, "--avatar", photo, "--no-avatar")
	multi := sc.one("", "set", paint.ID, "--title", "Paint", "--date", "2027-02-01", "--assignee", ann.ID)
	for col, want := range map[string]any{"title": "Paint", "date": "2027-02-01", "assignee_id": ann.ID} {
		wantRow(t, multi, col, want)
	}

	// Reorder among siblings.
	sc.wantKids(reno.ID, "Prep", "Sand floor", "Paint", "Trim", "Finish")
	sc.one("reorder", "mv", trim.ID, "--up")
	sc.wantKids(reno.ID, "Prep", "Sand floor", "Trim", "Paint", "Finish")
	sc.one("reorder", "mv", trim.ID, "--down")
	sc.wantKids(reno.ID, "Prep", "Sand floor", "Paint", "Trim", "Finish")
	sc.one("reorder", "mv", trim.ID, "--first")
	sc.wantKids(reno.ID, "Trim", "Prep", "Sand floor", "Paint", "Finish")
	sc.one("reorder", "mv", trim.ID, "--last")
	sc.wantKids(reno.ID, "Prep", "Sand floor", "Paint", "Finish", "Trim")
	sc.one("reorder", "mv", trim.ID, "--before", sand.ID)
	sc.wantKids(reno.ID, "Prep", "Trim", "Sand floor", "Paint", "Finish")
	sc.one("reorder", "mv", trim.ID, "--after", paint.ID[:7])
	sc.wantKids(reno.ID, "Prep", "Sand floor", "Paint", "Trim", "Finish")
	if rs := sc.write("reorder", "mv", prep.ID, "--up"); len(rs) != 0 {
		t.Fatalf("--up on the first sibling sends nothing: %+v", rs)
	}
	var areas []M
	sc.read("", &areas, "ls", "areas")
	if got := labels(areas); !slices.Equal(got, []string{"House", "Work"}) {
		t.Fatalf("areas %q", got)
	}
	sc.one("reorder", "mv", work.ID, "--first")
	sc.read("", &areas, "ls", "areas")
	if got := labels(areas); !slices.Equal(got, []string{"Work", "House"}) {
		t.Fatalf("areas after mv --first %q", got)
	}
	sc.one("reorder", "mv", work.ID, "--after", home.ID)

	// Indent and outdent.
	wantRow(t, sc.one("indent", "mv", paint.ID, "--indent"), "parent_id", sand.ID)
	sc.wantKids(sand.ID, "Edges", "Paint")
	sc.wantKids(reno.ID, "Prep", "Sand floor", "Trim", "Finish")
	outdented := sc.one("outdent", "mv", paint.ID, "--outdent")
	wantRow(t, outdented, "parent_id", reno.ID)
	wantRow(t, outdented, "area_id", nil)
	sc.wantKids(reno.ID, "Prep", "Sand floor", "Paint", "Trim", "Finish")
	sc.fail("", exitUsage, "usage", "mv", prep.ID, "--indent")
	sc.fail("", exitUsage, "usage", "mv", reno.ID, "--outdent")

	// Move to another area, to the Inbox, and under another task.
	moved := sc.one("area.move", "mv", call.ID, "--area", work.ID)
	wantRow(t, moved, "area_id", work.ID)
	wantRow(t, moved, "parent_id", nil)
	sc.wantKids(work.ID, "Desk", "Call the plumber")
	wantRow(t, sc.one("area.move", "mv", call.ID, "--inbox"), "area_id", nil)
	wantRow(t, sc.one("area.move", "mv", reno.ID, "--area", work.ID, "--first"), "area_id", work.ID)
	sc.wantKids(work.ID, "Renovate", "Desk")
	sc.one("area.move", "mv", reno.ID, "--area", home.ID)
	under := sc.one("move.under", "mv", call.ID, "--parent", trim.ID)
	wantRow(t, under, "parent_id", trim.ID)
	wantRow(t, under, "area_id", nil)
	sc.wantKids(trim.ID, "Call the plumber")
	if rs := sc.write("move.under", "mv", call.ID, "--parent", trim.ID); len(rs) != 0 {
		t.Fatalf("a move to the current placement sends nothing: %+v", rs)
	}

	// Complete, reopen, backlog.
	rs := sc.write("complete", "done", trim.ID, edges.ID)
	if len(rs) != 2 || rs[0].ID != trim.ID || rs[1].ID != edges.ID {
		t.Fatalf("done of two ids: %+v", rs)
	}
	for _, r := range rs {
		wantRow(t, r, "status", "done")
		if r.Row["completed_at"] == nil {
			t.Fatalf("done without completed_at: %v", r.Row)
		}
	}
	reopened := sc.one("reopen", "reopen", trim.ID)
	wantRow(t, reopened, "status", "open")
	wantRow(t, reopened, "completed_at", nil)
	wantRow(t, sc.one("backlog.send", "set", edges.ID, "--status", "backlog"), "status", "backlog")
	wantRow(t, sc.one("backlog.restore", "set", edges.ID, "--status", "open"), "status", "open")
	wantRow(t, sc.one("backlog.restore", "set", big.ID, "--status", "open"), "status", "open")

	// Reads: the default tree, typed lists, show.
	sc.one("complete", "done", finishID(sc, reno.ID))
	tree := sc.run("", "", "ls")
	if tree.code != 0 {
		t.Fatal(tree)
	}
	wantLines := []string{"Inbox", "House  " + home.ID[:8], "  " + reno.ID[:8] + " [ ] Renovate  2026-12-24  @Ann B",
		"    " + sand.ID[:8] + " [ ] Sand floor", "      " + edges.ID[:8] + " [ ] Edges",
		"    " + trim.ID[:8] + " [ ] Trim", "      " + call.ID[:8] + " [ ] Call the plumber"}
	for _, l := range wantLines {
		if !slices.Contains(strings.Split(tree.stdout, "\n"), l) {
			t.Fatalf("ls lacks line %q\n%s", l, tree.stdout)
		}
	}
	if strings.Contains(tree.stdout, "Finish") || strings.Contains(tree.stdout, "Someday") {
		t.Fatalf("ls lists done or backlog items by default\n%s", tree.stdout)
	}
	var items []M
	sc.read("", &items, "ls")
	if got := labels(items); !slices.Equal(got[:3], []string{"Garden", "Solo", "Renovate"}) || slices.Contains(got, "Finish") {
		t.Fatalf("ls --json order %q", got)
	}
	sc.read("", &items, "ls", "tasks", "--status", "done")
	if got := labels(items); !slices.Equal(got, []string{"Finish"}) {
		t.Fatalf("ls tasks --status done: %q", got)
	}
	sc.read("", &items, "ls", "--all", "--inbox")
	if got := labels(items); !slices.Equal(got, []string{"Someday", "Garden", "Solo"}) {
		t.Fatalf("ls --all --inbox: %q", got)
	}
	sc.read("", &items, "ls", "--assignee", ann.ID)
	if got := labels(items); !slices.Equal(got, []string{"Renovate", "Paint", "Desk"}) {
		t.Fatalf("ls --assignee: %q", got)
	}
	sc.read("", &items, "ls", "--date-from", "2026-12-24", "--date-to", "+99999")
	if got := labels(items); !slices.Equal(got, []string{"Renovate", "Paint"}) {
		t.Fatalf("ls --date-from --date-to: %q", got)
	}
	sc.read("", &items, "ls", "--parent", sand.ID)
	if got := labels(items); !slices.Equal(got, []string{"Edges"}) {
		t.Fatalf("ls --parent: %q", got)
	}
	var people, views []M
	sc.read("", &people, "ls", "people")
	sc.read("", &views, "ls", "views")
	if !slices.Equal(labels(people), []string{"Ann B"}) || len(views) != 6 {
		t.Fatalf("ls people %v, ls views %d rows", labels(people), len(views))
	}
	shownReno := sc.show("open", reno.ID[:6])
	if shownReno.Table != "items" || sv(shownReno.Row["id"]) != reno.ID || len(shownReno.Children) != 5 {
		t.Fatalf("show task: %+v", shownReno)
	}
	if shownHome := sc.show("open", home.ID); shownHome.Table != "areas" || !slices.Equal(labels(shownHome.Contents), []string{"Renovate"}) {
		t.Fatalf("show area: %+v", shownHome)
	}
	if shownAnn := sc.show("open", ann.ID); shownAnn.Table != "people" || !slices.Equal(labels(shownAnn.Assigned), []string{"Renovate", "Paint", "Desk"}) {
		t.Fatalf("show person: %+v", shownAnn)
	}
	if human := sc.run("open", "", "show", sand.ID); human.code != 0 || !strings.Contains(human.stdout, "title: Sand floor\n") ||
		!strings.Contains(human.stdout, "children:\n  "+edges.ID[:8]+" [ ] Edges\n") {
		t.Fatalf("show human output\n%s", human)
	}

	// Delete and restore, including an area with everything in it.
	wantRow(t, sc.one("delete", "rm", trim.ID), "status", "open")
	sc.read("", &items, "ls", "--all")
	if got := labels(items); slices.Contains(got, "Trim") || slices.Contains(got, "Call the plumber") {
		t.Fatalf("deleted task and its child still listed: %q", got)
	}
	if again := sc.write("delete", "rm", trim.ID); len(again) != 1 || again[0].Row != nil {
		t.Fatalf("rm of a deleted row is a no-op with row null: %+v", again)
	}
	wantRow(t, sc.one("restore", "restore", trim.ID), "deleted_at", nil)
	wantRow(t, sc.one("delete", "rm", work.ID), "name", "Work")
	sc.read("", &items, "ls")
	if slices.Contains(labels(items), "Desk") {
		t.Fatal("items of a deleted area still listed")
	}
	var trash []struct {
		Table string `json:"table"`
		ID    string `json:"id"`
		Row   M      `json:"row"`
	}
	sc.read("", &trash, "ls", "trash")
	if len(trash) != 1 || trash[0].Table != "areas" || trash[0].ID != work.ID {
		t.Fatalf("ls trash: %+v", trash)
	}
	wantRow(t, sc.one("restore", "restore", work.ID[:6]), "deleted_at", nil)
	sc.read("", &items, "ls")
	if !slices.Contains(labels(items), "Desk") {
		t.Fatal("restoring the area did not bring back its items")
	}
	if rs := sc.write("restore", "restore", work.ID); len(rs) != 1 || rs[0].Row != nil {
		t.Fatalf("restore of a live row is a no-op: %+v", rs)
	}

	// Idempotent retries apply once.
	first := sc.one("task.create", "add", "task", "Keyed", "--idempotency-key", "retry-1")
	again := sc.write("task.create", "add", "task", "Keyed", "--idempotency-key", "retry-1")
	if len(again) != 1 || !again[0].Duplicate || again[0].ID != first.ID || again[0].Seq != first.Seq || sv(again[0].Row["title"]) != "Keyed" {
		t.Fatalf("keyed retry: %+v, first %+v", again, first)
	}
	if n := sc.count("SELECT count(*) FROM items WHERE title = ?", "Keyed"); n != 1 {
		t.Fatalf("keyed add applied %d times", n)
	}
	sc.one("reorder", "mv", prep.ID, "--last", "--idempotency-key", "retry-2")
	sc.wantKids(reno.ID, "Sand floor", "Paint", "Trim", "Finish", "Prep")
	sc.one("reorder", "mv", sand.ID, "--last")
	reMv := sc.write("reorder", "mv", prep.ID, "--last", "--idempotency-key", "retry-2")
	if len(reMv) != 1 || !reMv[0].Duplicate {
		t.Fatalf("keyed mv retry: %+v", reMv)
	}
	sc.wantKids(reno.ID, "Paint", "Trim", "Finish", "Prep", "Sand floor")
	if n := sc.count("SELECT count(*) FROM changes WHERE client_id = ?", `"cli:key:retry-2"`); n != 1 {
		t.Fatalf("keyed mv logged %d changes", n)
	}
	multiKey := sc.write("complete", "done", trim.ID, prep.ID, "--idempotency-key", "retry-3")
	reMulti := sc.write("complete", "done", trim.ID, prep.ID, "--idempotency-key", "retry-3")
	if len(reMulti) != 2 || !reMulti[0].Duplicate || !reMulti[1].Duplicate || reMulti[1].Seq != multiKey[1].Seq {
		t.Fatalf("keyed done retry: %+v", reMulti)
	}
	sc.fail("", exitReject, "seq_reused", "add", "task", "Other", "--idempotency-key", "retry-1")
	sc.fail("", exitReject, "seq_reused", "done", trim.ID, "--idempotency-key", "retry-3")
	sc.write("reopen", "reopen", trim.ID, prep.ID)

	// Conflicts: applied, but a rule changed the outcome (exit 5).
	sc.one("delete", "rm", sand.ID)
	r := sc.fail("child.add", exitConflict, "placement_trashed", "add", "task", "Orphan", "--parent", sand.ID)
	var doc writeDoc
	decodeStrict(t, r, r.stdout, &doc)
	if *doc.OK || len(doc.Results) != 1 || doc.Results[0].Row["parent_id"] != nil ||
		len(doc.Results[0].Conflicts) != 1 || doc.Results[0].Conflicts[0]["rule"] != "placement_trashed" {
		t.Fatalf("placement_trashed output: %+v", doc)
	}
	orphanConflict := sv(doc.Results[0].Conflicts[0]["id"])
	sc.fail("move.under", exitConflict, "move_cycle", "mv", trim.ID, "--parent", call.ID)
	sc.fail("rename", exitConflict, "edit_in_trash", "set", edges.ID, "--title", "Edges and corners")
	human := sc.run("", "", "mv", trim.ID, "--parent", call.ID)
	if human.code != exitConflict || !strings.Contains(human.stdout, " move_cycle: ") ||
		human.stderr != "localaction: applied, but a conflict rule changed the outcome: move_cycle\n" {
		t.Fatalf("human conflict output\n%s", human)
	}
	var conflicts []M
	sc.read("", &conflicts, "conflict", "ls")
	rules := []string{}
	for _, c := range conflicts {
		rules = append(rules, sv(c["rule"]))
	}
	if !slices.Equal(rules, []string{"placement_trashed", "move_cycle", "edit_in_trash", "move_cycle"}) {
		t.Fatalf("conflict ls rules %q", rules)
	}
	sc.one("", "rm", orphanConflict)
	sc.read("", &conflicts, "conflict", "ls")
	var all []M
	sc.read("", &all, "conflict", "ls", "--all")
	if len(conflicts) != 3 || len(all) != 4 {
		t.Fatalf("dismissed conflict: %d listed, %d with --all", len(conflicts), len(all))
	}
	sc.one("restore", "restore", sand.ID)

	// Hard rejects (exit 4), not found (exit 3), usage errors (exit 2).
	sc.fail("color.set", exitReject, "bad_value", "set", home.ID, "--color", "chartreuse")
	sc.fail("icon.set", exitReject, "bad_value", "set", home.ID, "--icon", "not-an-icon")
	sc.fail("date.set", exitReject, "bad_value", "set", paint.ID, "--date", "2026-02-30")
	sc.fail("", exitReject, "bad_value", "set", paint.ID, "--status", "someday")
	sc.fail("", exitNotFound, "not_found", "show", "no-such-row")
	sc.fail("", exitNotFound, "not_found", "done", "abc")
	sc.fail("", exitNotFound, "not_found", "add", "task", "X", "--parent", "nothing-here")
	srv.push(t, M{"client_seq": 1, "op": "put", "table": "people", "id": "dupe-prefix-1", "values": M{"name": "One"}},
		M{"client_seq": 2, "op": "put", "table": "people", "id": "dupe-prefix-2", "values": M{"name": "Two"}})
	sc.fail("", exitNotFound, "ambiguous_id", "show", "dupe-prefix")
	if exact := sc.show("", "dupe-prefix-2"); exact.Row["name"] != "Two" {
		t.Fatalf("exact id: %+v", exact)
	}
	for _, args := range [][]string{
		{"ls", "--bogus"}, {"add", "task"}, {"add", "widget", "x"}, {"set", paint.ID},
		{"set", home.ID, "--date", "today"}, {"set", paint.ID, "--date", "next week"},
		{"set", paint.ID, "--date", "today", "--no-date"}, {"mv", paint.ID, "--indent", "--outdent"},
		{"mv", paint.ID}, {"mv", home.ID, "--inbox"}, {"mv", paint.ID, "--area", home.ID, "--up"},
		{"ls", "people", "--status", "done"},
		{"ls", "--status", "finished"}, {"show"}, {"log", "--limit", "0"}, {"query"}, {"export", "extra"},
		{"show", "--idempotency-key", "k", reno.ID}, {"bogus-verb"},
	} {
		sc.fail("", exitUsage, "usage", args...)
	}
	if r := sc.run("", "", "ls", "--bogus"); r.code != exitUsage || r.stderr != "localaction: unknown flag --bogus\n" || r.stdout != "" {
		t.Fatalf("human usage error\n%s", r)
	}

	subAreas(sc, home, work, reno)

	// Auth and reachability.
	r = cliIn(t, srv.home, "", []string{"LOCALACTION_SERVER=" + srv.base}, "ls", "--json", "--token", "wrong")
	if r.code != exitUnauthorized || errorCode(t, r) != "unauthorized" {
		t.Fatalf("wrong token\n%s", r)
	}
	r = cliIn(t, srv.home, "", nil, "--server", closedPortURL(t), "--token", srv.token, "ls", "--json")
	if r.code != exitUnavailable || errorCode(t, r) != "unavailable" {
		t.Fatalf("unreachable server\n%s", r)
	}
	r = cliIn(t, srv.home, "", nil, "--server", closedPortURL(t), "rm", reno.ID)
	if r.code != exitUnavailable || !strings.HasPrefix(r.stderr, "localaction: server unreachable at ") {
		t.Fatalf("unreachable server, human\n%s", r)
	}
	// Flags anywhere, the env-free --server/--token pair, and the default token file.
	r = cliIn(t, srv.home, "", nil, "--json", "ls", "--server", srv.base, "areas", "--token", srv.token)
	if r.code != 0 || !strings.HasPrefix(r.stdout, "[{") {
		t.Fatalf("flags around the verb\n%s", r)
	}
	tokenFile := filepath.Join(srv.home, "xdg", "localaction", "token")
	if err := os.MkdirAll(filepath.Dir(tokenFile), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(tokenFile, []byte(srv.token+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	r = cliIn(t, srv.home, "", []string{"LOCALACTION_SERVER=" + srv.base}, "ls", "people", "--json")
	if r.code != 0 || !strings.Contains(r.stdout, `"Ann B"`) {
		t.Fatalf("default token file\n%s", r)
	}

	// The change log: pages, human lines, and the live feed.
	var page struct {
		Changes []json.RawMessage `json:"changes"`
		Cursor  int64             `json:"cursor"`
		More    bool              `json:"more"`
	}
	sc.read("", &page, "log", "--limit", "2")
	if len(page.Changes) != 2 || !page.More || page.Cursor != 2 {
		t.Fatalf("log page: %d changes, cursor %d, more %v", len(page.Changes), page.Cursor, page.More)
	}
	var firstChange struct {
		Seq     int64 `json:"seq"`
		Command M     `json:"command"`
	}
	json.Unmarshal(page.Changes[0], &firstChange)
	if firstChange.Seq != 1 || firstChange.Command["id"] != home.ID {
		t.Fatalf("first change %+v", firstChange)
	}
	sc.read("", &page, "log", "--after", "1000000")
	if len(page.Changes) != 0 || page.More || page.Cursor != 1000000 {
		t.Fatalf("log past the end: %+v", page)
	}
	if lines := sc.run("", "", "log", "--after", "0", "--limit", "1"); lines.code != 0 ||
		!strings.HasPrefix(lines.stdout, "1 ") || !strings.Contains(lines.stdout, " put areas "+home.ID) ||
		!strings.Contains(lines.stdout, "more: localaction log --after 1\n") {
		t.Fatalf("log human output\n%s", lines)
	}
	followLog(t, sc)

	// query, schema, export, help.
	var q struct {
		Columns []string `json:"columns"`
		Rows    [][]any  `json:"rows"`
	}
	r = sc.run("", "SELECT title FROM items WHERE id = ?", "query", "-", reno.ID, "--json")
	if r.code != 0 || json.Unmarshal([]byte(r.stdout), &q) != nil || len(q.Rows) != 1 || q.Rows[0][0] != "Renovate" {
		t.Fatalf("query -\n%s", r)
	}
	if r := sc.run("", "", "query", "SELECT ? AS a, ? AS b, ? AS c", "7", `"7"`, "null"); r.code != 0 || r.stdout != "a\tb\tc\n7\t7\tNULL\n" {
		t.Fatalf("query human output\n%s", r)
	}
	sc.fail("", exitReject, "query_error", "query", "SELECT nope FROM nowhere")
	var schema struct {
		SchemaVersion int `json:"schema_version"`
		Tables        []struct {
			Name    string `json:"name"`
			Columns []M    `json:"columns"`
		} `json:"tables"`
		Enums map[string][]string `json:"enums"`
	}
	sc.read("", &schema, "schema")
	if schema.SchemaVersion != contract.SchemaVersion() || len(schema.Tables) == 0 || !slices.Equal(schema.Enums["status"], contract.Enum("status")) {
		t.Fatalf("schema: %+v", schema)
	}
	exportDoc(t, sc, reno.ID)
	for _, args := range [][]string{{"help"}, {"help", "mv"}, {"mv", "--help"}, {"add", "task", "-h"}, {"--help"}} {
		r := sc.run("", "", args...)
		if r.code != 0 || !strings.Contains(r.stdout, "$ localaction ") || r.stderr != "" {
			t.Fatalf("help\n%s", r)
		}
	}

	t.Run("every contract action has its CLI verb exercised", func(t *testing.T) {
		for _, a := range contract.Get().Actions {
			words, flags := parseActionCLI(a.CLI)
			var matching [][]string
			for _, inv := range sc.used[a.ID] {
				if slices.Equal(inv[:min(len(words), len(inv))], words) {
					matching = append(matching, inv)
				}
			}
			if len(matching) == 0 {
				t.Errorf("action %s (%q) was never run as `localaction %s`", a.ID, a.CLI, strings.Join(words, " "))
				continue
			}
			for _, f := range flags {
				if !slices.ContainsFunc(matching, func(inv []string) bool { return slices.Contains(inv, f) }) {
					t.Errorf("action %s (%q): flag %s never exercised", a.ID, a.CLI, f)
				}
			}
		}
	})
}

// subAreas covers areas nested two levels deep: creating, moving, reordering, the depth limits
// (usage errors that send nothing), the nested ls and show, and Trash inheritance. home holds the
// task reno; work and home are top-level areas with no sub-areas.
func subAreas(sc *scenario, home, work, reno result) {
	t := sc.t
	sc.wantAreaTree("House", "Work")

	// Create sub-areas: appended last among the parent's sub-areas.
	garden := sc.one("area.create", "add", "area", "Garden", "--parent", home.ID[:8])
	wantRow(t, garden, "parent_id", home.ID)
	shed := sc.one("area.create", "add", "area", "Shed", "--parent", home.ID, "--color", "amber")
	wantRow(t, shed, "parent_id", home.ID)
	if sv(garden.Row["position"]) >= sv(shed.Row["position"]) {
		t.Fatalf("Shed is not after Garden: %v %v", garden.Row["position"], shed.Row["position"])
	}
	yard := sc.one("area.create", "add", "area", "Yard", "--parent", work.ID)
	sc.wantAreaTree("House", "House/Garden", "House/Shed", "Work", "Work/Yard")
	if r := sc.run("", "", "ls", "areas"); r.code != 0 || !strings.Contains(r.stdout, "\n  "+garden.ID[:8]+"  Garden\n") ||
		!strings.Contains(r.stdout, "\n  "+shed.ID[:8]+"  Shed  (amber)\n") || strings.Contains(r.stdout, "\n"+garden.ID[:8]) {
		t.Fatalf("ls areas human output indents sub-areas\n%s", r)
	}

	// ls, ls --area, and show include sub-areas.
	weed := sc.one("task.create", "add", "task", "Weed", "--area", garden.ID)
	var items []M
	sc.read("", &items, "ls", "--area", home.ID)
	if got := labels(items); len(got) < 2 || got[0] != "Renovate" || got[len(got)-1] != "Weed" {
		t.Fatalf("ls --area of a top-level area lists its sub-areas' items after its own: %q", got)
	}
	sc.read("", &items, "ls", "--area", garden.ID)
	if got := labels(items); !slices.Equal(got, []string{"Weed"}) {
		t.Fatalf("ls --area of a sub-area: %q", got)
	}
	if r := sc.run("", "", "ls"); r.code != 0 || !strings.Contains(r.stdout, "\nHouse › Garden  "+garden.ID[:8]+"\n  "+weed.ID[:8]+" [ ] Weed\n") {
		t.Fatalf("ls groups a sub-area's items under Parent › Sub\n%s", r)
	}
	shownHome := sc.show("", home.ID)
	if !slices.Equal(labels(shownHome.SubAreas), []string{"Garden", "Shed"}) || !slices.Equal(labels(shownHome.Contents), []string{"Renovate"}) {
		t.Fatalf("show area: sub_areas %q, contents %q", labels(shownHome.SubAreas), labels(shownHome.Contents))
	}
	if shownGarden := sc.show("", garden.ID); shownGarden.SubAreas == nil || len(shownGarden.SubAreas) != 0 ||
		!slices.Equal(labels(shownGarden.Contents), []string{"Weed"}) || shownGarden.Row["parent_id"] != home.ID {
		t.Fatalf("show sub-area: %+v", shownGarden)
	}
	if r := sc.run("", "", "show", home.ID); r.code != 0 ||
		!strings.Contains(r.stdout, "sub_areas:\n  "+garden.ID[:8]+"  Garden\n  "+shed.ID[:8]+"  Shed  (amber)\ncontents:\n") {
		t.Fatalf("show area human output\n%s", r)
	}

	// Move a sub-area to another parent (appended last), to the top level, and back.
	moved := sc.one("area.nest", "mv", shed.ID, "--parent", work.ID[:8])
	wantRow(t, moved, "parent_id", work.ID)
	if sv(moved.Row["position"]) <= sv(yard.Row["position"]) {
		t.Fatalf("Shed is not after Yard: %v %v", moved.Row["position"], yard.Row["position"])
	}
	sc.wantAreaTree("House", "House/Garden", "Work", "Work/Yard", "Work/Shed")
	top := sc.one("area.nest", "mv", shed.ID, "--top")
	wantRow(t, top, "parent_id", nil)
	sc.wantAreaTree("House", "House/Garden", "Work", "Work/Yard", "Shed")
	if rs := sc.write("area.nest", "mv", shed.ID, "--top"); len(rs) != 0 {
		t.Fatalf("--top on a top-level area sends nothing: %+v", rs)
	}
	sc.one("area.nest", "mv", shed.ID, "--parent", home.ID)
	if rs := sc.write("area.nest", "mv", shed.ID, "--parent", home.ID); len(rs) != 0 {
		t.Fatalf("--parent on the current parent sends nothing: %+v", rs)
	}
	sc.wantAreaTree("House", "House/Garden", "House/Shed", "Work", "Work/Yard")
	// A keyed nest applies once.
	keyed := sc.one("area.nest", "mv", shed.ID, "--parent", work.ID, "--idempotency-key", "nest-1")
	again := sc.write("area.nest", "mv", shed.ID, "--parent", work.ID, "--idempotency-key", "nest-1")
	if len(again) != 1 || !again[0].Duplicate || again[0].Seq != keyed.Seq {
		t.Fatalf("keyed nest retry: %+v, first %+v", again, keyed)
	}
	sc.one("area.nest", "mv", shed.ID, "--parent", home.ID, "--first")
	sc.wantAreaTree("House", "House/Shed", "House/Garden", "Work", "Work/Yard")

	// Order among the siblings with the same parent.
	sc.one("reorder", "mv", shed.ID, "--after", garden.ID)
	sc.wantAreaTree("House", "House/Garden", "House/Shed", "Work", "Work/Yard")
	sc.one("reorder", "mv", shed.ID, "--up")
	sc.wantAreaTree("House", "House/Shed", "House/Garden", "Work", "Work/Yard")
	sc.one("reorder", "mv", shed.ID, "--down")
	sc.wantAreaTree("House", "House/Garden", "House/Shed", "Work", "Work/Yard")
	sc.one("reorder", "mv", shed.ID, "--first")
	sc.one("reorder", "mv", shed.ID, "--last")
	sc.wantAreaTree("House", "House/Garden", "House/Shed", "Work", "Work/Yard")
	if rs := sc.write("reorder", "mv", shed.ID, "--down"); len(rs) != 0 {
		t.Fatalf("--down on the last sub-area sends nothing: %+v", rs)
	}
	sc.one("reorder", "mv", work.ID, "--first")
	sc.wantAreaTree("Work", "Work/Yard", "House", "House/Garden", "House/Shed")
	sc.one("reorder", "mv", work.ID, "--after", home.ID)
	// --before/--after alone take the sibling's parent: Yard joins House ahead of Garden.
	joined := sc.one("area.nest", "mv", yard.ID, "--before", garden.ID)
	wantRow(t, joined, "parent_id", home.ID)
	sc.wantAreaTree("House", "House/Yard", "House/Garden", "House/Shed", "Work")
	sc.one("area.nest", "mv", yard.ID, "--parent", work.ID)
	sc.wantAreaTree("House", "House/Garden", "House/Shed", "Work", "Work/Yard")
	sc.one("area.nest", "mv", yard.ID, "--after", home.ID)
	wantRow(t, sc.one("area.nest", "mv", yard.ID, "--parent", work.ID, "--last"), "parent_id", work.ID)
	// A sub-area moved before a top-level area becomes top-level.
	wantRow(t, sc.one("area.nest", "mv", shed.ID, "--before", work.ID), "parent_id", nil)
	sc.wantAreaTree("House", "House/Garden", "Shed", "Work", "Work/Yard")
	sc.one("area.nest", "mv", shed.ID, "--parent", home.ID)

	// Depth and placement errors are usage errors that send nothing; unknown ids are not found.
	old := sc.one("area.create", "add", "area", "Old")
	sc.one("delete", "rm", old.ID)
	before := sc.count("SELECT count(*) FROM changes")
	for _, args := range [][]string{
		{"add", "area", "Beds", "--parent", garden.ID},             // under a sub-area
		{"add", "area", "Beds", "--parent", old.ID},                // under an area in Trash
		{"add", "area", "Beds", "--parent", weed.ID},               // not an area
		{"mv", work.ID, "--parent", garden.ID},                     // under a sub-area
		{"mv", home.ID, "--parent", work.ID},                       // has live sub-areas
		{"mv", home.ID, "--parent", home.ID},                       // itself
		{"mv", garden.ID, "--parent", old.ID},                      // under an area in Trash
		{"mv", garden.ID, "--parent", reno.ID},                     // not an area
		{"mv", work.ID, "--before", garden.ID},                     // would nest work under House
		{"mv", home.ID, "--before", yard.ID},                       // would nest House under Work
		{"mv", garden.ID, "--parent", work.ID, "--after", shed.ID}, // sibling is under another parent
		{"mv", garden.ID, "--top", "--before", shed.ID},            // likewise
		{"mv", garden.ID, "--parent", work.ID, "--up"},             // --up/--down keep the parent
		{"mv", garden.ID, "--top", "--parent", work.ID},            // exclusive placements
		{"mv", garden.ID, "--inbox"},                               // task-only placement
		{"mv", garden.ID, "--area", home.ID},                       // task-only placement
		{"mv", garden.ID, "--indent"},                              // task-only shift
		{"mv", reno.ID, "--top"},                                   // --top is for areas
		{"mv", garden.ID, "--before", garden.ID},                   // itself
		{"mv", garden.ID, "--before", reno.ID},                     // not an area
		{"add", "task", "Nope", "--top"},                           // flag not accepted
		{"ls", "areas", "--top"},                                   // flag not accepted
	} {
		sc.fail("", exitUsage, "usage", args...)
	}
	sc.fail("", exitNotFound, "not_found", "add", "area", "Beds", "--parent", "nothing-here")
	sc.fail("", exitNotFound, "not_found", "mv", garden.ID, "--parent", "nothing-here")
	if after := sc.count("SELECT count(*) FROM changes"); after != before {
		t.Fatalf("rejected invocations sent %d commands", after-before)
	}
	r := sc.run("", "", "mv", home.ID, "--parent", work.ID)
	if r.code != exitUsage || !strings.Contains(r.stderr, "two levels deep") {
		t.Fatalf("depth error names the limit\n%s", r)
	}
	sc.wantAreaTree("House", "House/Garden", "House/Shed", "Work", "Work/Yard")

	// A sub-area is in Trash with its parent; its items go with it. Restoring a sub-area whose
	// parent is in Trash lands it at the top level (conflict restore_to_top_level, exit 5).
	sc.one("delete", "rm", home.ID)
	sc.wantAreaTree("Work", "Work/Yard")
	var every []M
	sc.read("", &every, "ls", "areas", "--all")
	if len(every) != 6 {
		t.Fatalf("ls areas --all lists %d areas, want 6 with Old, House and its sub-areas", len(every))
	}
	if r := sc.run("", "", "ls", "areas", "--all"); !strings.Contains(r.stdout, "  "+garden.ID[:8]+"  Garden  (in Trash)\n") {
		t.Fatalf("a sub-area of a deleted area is in Trash\n%s", r)
	}
	sc.read("", &items, "ls", "--area", garden.ID)
	if len(items) != 0 {
		t.Fatalf("items of a sub-area in Trash are listed: %q", labels(items))
	}
	sc.read("", &items, "ls")
	if slices.Contains(labels(items), "Weed") {
		t.Fatal("ls lists a task in a sub-area of a deleted area")
	}
	sc.fail("", exitUsage, "usage", "mv", yard.ID, "--parent", home.ID)
	sc.one("restore", "restore", home.ID)
	sc.read("", &items, "ls", "--area", home.ID)
	if got := labels(items); len(got) < 2 || got[len(got)-1] != "Weed" {
		t.Fatalf("restoring the parent area brings its sub-areas back: %q", got)
	}
	sc.one("delete", "rm", garden.ID)
	sc.one("delete", "rm", home.ID)
	conflicted := sc.fail("restore", exitConflict, "restore_to_top_level", "restore", garden.ID)
	var doc writeDoc
	decodeStrict(t, conflicted, conflicted.stdout, &doc)
	if len(doc.Results) != 1 || doc.Results[0].Row["parent_id"] != nil || doc.Results[0].Row["deleted_at"] != nil {
		t.Fatalf("restore_to_top_level output\n%s", conflicted)
	}
	sc.one("restore", "restore", home.ID)
	sc.wantAreaTree("House", "House/Shed", "Work", "Work/Yard", "Garden")
}

// finishID returns the id of the task's child titled Finish.
func finishID(sc *scenario, parent string) string {
	sc.t.Helper()
	for _, c := range sc.show("", parent).Children {
		if c["title"] == "Finish" {
			return sv(c["id"])
		}
	}
	sc.t.Fatal("no Finish task")
	return ""
}

// followLog runs `log --follow --json`, makes a write, reads it from the feed, and interrupts the
// follower, which exits 0.
func followLog(t *testing.T, sc *scenario) {
	t.Helper()
	var page struct {
		Changes []json.RawMessage `json:"changes"`
		Cursor  int64             `json:"cursor"`
		More    bool              `json:"more"`
	}
	sc.read("", &page, "log", "--after", "0", "--limit", "1000")
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, binary, "log", "--follow", "--json", "--after", jsonInt(page.Cursor-1))
	cmd.Env = isolatedEnv(sc.srv.home, sc.srv.env()...)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	lines := bufio.NewScanner(stdout)
	next := func() M {
		t.Helper()
		if !lines.Scan() {
			t.Fatalf("follow ended early: %v", lines.Err())
		}
		var ch M
		if err := json.Unmarshal(lines.Bytes(), &ch); err != nil {
			t.Fatalf("follow line %q: %v", lines.Text(), err)
		}
		return ch
	}
	if ch := next(); ch["seq"] != float64(page.Cursor) {
		t.Fatalf("follow backlog: %v, want seq %d", ch, page.Cursor)
	}
	added := sc.one("person.create", "add", "person", "Bo")
	if ch := next(); ch["seq"] != float64(added.Seq) || ch["client_seq"] != float64(1) {
		t.Fatalf("follow live: %v, want seq %d", ch, added.Seq)
	}
	cmd.Process.Signal(os.Interrupt)
	if err := cmd.Wait(); err != nil {
		t.Fatalf("follow after interrupt: %v", err)
	}
}

// exportDoc runs `export` and checks the document: the contract's fields, the snapshot's rows at
// the same cursor, and the change log up to that cursor, oldest first. --json prints it the same.
func exportDoc(t *testing.T, sc *scenario, itemID string) {
	t.Helper()
	r := sc.run("", "", "export")
	if r.code != 0 || r.stderr != "" || !strings.HasSuffix(r.stdout, "}\n") {
		t.Fatalf("export\n%s", r)
	}
	type exportChange struct {
		Seq       int64  `json:"seq"`
		ClientID  string `json:"client_id"`
		ClientSeq int64  `json:"client_seq"`
		CreatedAt string `json:"created_at"`
		Command   M      `json:"command"`
		Rows      []M    `json:"rows"`
	}
	var doc struct {
		SchemaVersion int            `json:"schema_version"`
		ServerID      string         `json:"server_id"`
		ExportedAt    string         `json:"exported_at"`
		Cursor        int64          `json:"cursor"`
		Tables        map[string][]M `json:"tables"`
		Changes       []exportChange `json:"changes"`
	}
	decodeStrict(t, r, r.stdout, &doc)
	if doc.SchemaVersion != contract.SchemaVersion() || doc.ServerID == "" || doc.Cursor <= 0 {
		t.Fatalf("export: schema_version %d, server_id %q, cursor %d", doc.SchemaVersion, doc.ServerID, doc.Cursor)
	}
	if at, err := time.Parse(commandpkg.TimeLayout, doc.ExportedAt); err != nil ||
		at.Format(commandpkg.TimeLayout) != doc.ExportedAt || time.Since(at).Abs() > time.Minute {
		t.Fatalf("export: exported_at %q", doc.ExportedAt)
	}
	if !slices.ContainsFunc(doc.Tables["items"], func(row M) bool { return row["id"] == itemID }) {
		t.Fatalf("export: item %s missing from %d items", itemID, len(doc.Tables["items"]))
	}
	if !slices.ContainsFunc(doc.Tables["conflicts"], func(row M) bool { return row["deleted_at"] != nil }) {
		t.Fatal("export: the dismissed conflict is missing")
	}
	var snap struct {
		Cursor int64          `json:"cursor"`
		Tables map[string][]M `json:"tables"`
	}
	if err := json.Unmarshal(sc.srv.snapshot(t), &snap); err != nil {
		t.Fatal(err)
	}
	if snap.Cursor != doc.Cursor || !reflect.DeepEqual(snap.Tables, doc.Tables) {
		t.Fatalf("export tables differ from the snapshot (cursor %d, snapshot cursor %d)", doc.Cursor, snap.Cursor)
	}
	if len(doc.Changes) == 0 || doc.Changes[len(doc.Changes)-1].Seq != doc.Cursor {
		t.Fatalf("export: %d changes, want the log ending at cursor %d", len(doc.Changes), doc.Cursor)
	}
	for i := 1; i < len(doc.Changes); i++ {
		if doc.Changes[i].Seq <= doc.Changes[i-1].Seq {
			t.Fatalf("export: change seqs not ascending at %d: %d after %d", i, doc.Changes[i].Seq, doc.Changes[i-1].Seq)
		}
	}
	var page struct {
		Changes []exportChange `json:"changes"`
		Cursor  int64          `json:"cursor"`
		More    bool           `json:"more"`
	}
	sc.read("", &page, "log", "--after", jsonInt(doc.Changes[0].Seq-1), "--limit", "1000")
	if page.More || !reflect.DeepEqual(page.Changes, doc.Changes) {
		t.Fatalf("export changes differ from the log: %d exported, %d logged", len(doc.Changes), len(page.Changes))
	}
	var again struct {
		Cursor int64 `json:"cursor"`
	}
	r = sc.run("", "", "export", "--json")
	if r.code != 0 || r.stderr != "" || json.Unmarshal([]byte(r.stdout), &again) != nil || again.Cursor != doc.Cursor {
		t.Fatalf("export --json\n%s", r)
	}
}

func jsonInt(n int64) string {
	data, _ := json.Marshal(n)
	return string(data)
}

// parseActionCLI splits an action's `cli` text (contract.json) into its verb words and the flags
// it names, e.g. "mv <id> --before|--after <id>" → [mv], [--before --after].
func parseActionCLI(cli string) (words, flags []string) {
	fields := strings.Fields(cli)
	for len(fields) > 0 && !strings.HasPrefix(fields[0], "<") && !strings.HasPrefix(fields[0], "-") {
		words, fields = append(words, fields[0]), fields[1:]
	}
	for _, f := range fields {
		for _, part := range strings.FieldsFunc(f, func(r rune) bool { return r == '|' || r == '/' }) {
			if strings.HasPrefix(part, "--") {
				flags = append(flags, part)
			}
		}
	}
	return words, flags
}

// TestContractActionsHaveCLIVerbs checks every action in contract.json against the verb table: its
// verb form exists and accepts every flag its `cli` text names, and its help documents them.
func TestContractActionsHaveCLIVerbs(t *testing.T) {
	if len(contract.Get().Actions) == 0 {
		t.Fatal("contract.json lists no actions")
	}
	for _, a := range contract.Get().Actions {
		words, flags := parseActionCLI(a.CLI)
		if len(words) == 0 {
			t.Errorf("action %s: no verb in %q", a.ID, a.CLI)
			continue
		}
		cmd, rest := findCommand(words[0], words[1:])
		if cmd == nil || len(rest) > 0 {
			t.Errorf("action %s: no CLI verb %q", a.ID, strings.Join(words, " "))
			continue
		}
		help := verbHelp(words[0])
		for _, f := range flags {
			if !slices.Contains(cmd.flags, f[2:]) {
				t.Errorf("action %s: %s does not accept %s", a.ID, cmd.path, f)
			}
			if !strings.Contains(help, f) {
				t.Errorf("action %s: help for %s does not document %s", a.ID, words[0], f)
			}
		}
		if (a.Command == nil) == cmd.write {
			t.Errorf("action %s: write verb %v, but the action's command is %v", a.ID, cmd.write, a.Command)
		}
	}
}

// TestHelpCoversEveryVerb requires help for every verb: each flag the verb takes, and an example
// invocation with its output, JSON for client verbs.
func TestHelpCoversEveryVerb(t *testing.T) {
	for _, verb := range verbNames() {
		e := helpFor(verb)
		if e == nil {
			t.Errorf("no help for %s", verb)
			continue
		}
		help := verbHelp(verb)
		if !strings.Contains(help, "$ localaction "+verb) {
			t.Errorf("help %s has no example invocation", verb)
		}
		cmd := firstCommand(verb)
		if cmd == nil {
			continue
		}
		hasJSON := slices.ContainsFunc(e.examples, func(l string) bool {
			return json.Valid([]byte(l)) && (strings.HasPrefix(l, "{") || strings.HasPrefix(l, "["))
		})
		if !hasJSON && verb != "help" {
			t.Errorf("help %s shows no JSON output", verb)
		}
		for _, c := range commands() {
			if strings.Fields(c.path)[0] != verb {
				continue
			}
			for _, f := range c.flags {
				if !strings.Contains(help, "--"+f) {
					t.Errorf("help %s does not document --%s", verb, f)
				}
			}
		}
	}
	if !strings.Contains(overviewHelp(), "Exit codes:") {
		t.Error("overview help lacks the exit codes")
	}
}
