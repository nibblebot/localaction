package command

import (
	"fmt"
	"io/fs"
	"os"
	"reflect"
	"slices"
	"testing"
	"testing/fstest"
)

// newV2Harness runs the shipped migrations plus a test-only next schema version: views renamed to
// saved_views, areas.body renamed to notes, areas.color dropped. Clients built for an older version
// keep sending the old names.
func newV2Harness(t *testing.T) *harness {
	t.Helper()
	shipped, err := fs.Glob(os.DirFS("../store/migrations"), "*.sql")
	if err != nil {
		t.Fatal(err)
	}
	migrations := fstest.MapFS{}
	for _, name := range shipped {
		data, err := os.ReadFile("../store/migrations/" + name)
		if err != nil {
			t.Fatal(err)
		}
		migrations[name] = &fstest.MapFile{Data: data}
	}
	next := len(shipped) + 1
	migrations[fmt.Sprintf("%04d_rename.sql", next)] = &fstest.MapFile{Data: []byte(`-- test-only schema change.
-- rename-table: views -> saved_views
-- rename-column: areas.body -> notes

ALTER TABLE views RENAME TO saved_views;
ALTER TABLE areas RENAME COLUMN body TO notes;
ALTER TABLE areas DROP COLUMN color;
`)}
	h := newHarnessWith(t, migrations)
	if h.s.Version() != next {
		t.Fatalf("version %d", h.s.Version())
	}
	// The server code of the next version describes its own tables.
	specs := map[string]*tableSpec{}
	for name, spec := range shippedSpecs {
		specs[name] = spec
	}
	specs["saved_views"] = specs["views"]
	delete(specs, "views")
	specs["areas"] = &tableSpec{
		writable: map[string][]string{
			OpPut:   {"name", "notes", "parent_id", "position"},
			OpPatch: {"name", "notes"},
			OpMove:  {"parent_id", "position"},
		},
		required: map[string][]string{OpPut: {"name"}, OpMove: {"position"}},
		values: map[string]validator{"name": text, "notes": text, "parent_id": ref,
			"position": position},
	}
	h.e.specs = specs
	return h
}

func TestStaleClientAliasesRenamedNames(t *testing.T) {
	h := newV2Harness(t)
	res := h.pushV(1, put("views", "v", M{"name": "Mine", "scope": M{"type": "all"}}))[0]
	if res.Status != StatusApplied {
		t.Fatalf("stale put views: %+v", res)
	}
	if got := writes(t, res); !reflect.DeepEqual(got, []string{"saved_views/v"}) {
		t.Fatalf("writes %v", got)
	}
	if h.row("saved_views", "v")["position"] != "a5" {
		t.Fatal("aliased put did not append after the seed views")
	}

	h.apply(put("areas", "a", M{"name": "A"}))
	res = h.pushV(1, patch("areas", "a", M{"body": "kept"}))[0]
	if res.Status != StatusApplied || len(rulesOf(t, res)) != 0 || h.row("areas", "a")["notes"] != "kept" {
		t.Fatalf("stale patch body: %+v, row %v", res, h.row("areas", "a"))
	}

	// A resent stale batch is a duplicate: aliasing is deterministic.
	again := h.pushV(1, withSeq(patch("areas", "a", M{"body": "kept"}), res.ClientSeq))[0]
	if !again.Duplicate || again.Seq != res.Seq {
		t.Fatalf("resent stale command: %+v", again)
	}
}

func TestStaleClientRemovedNamesBecomeConflicts(t *testing.T) {
	h := newV2Harness(t)
	h.apply(put("areas", "a", M{"name": "A"}))

	cmd := patch("areas", "a", M{"body": "n", "color": "blue"})
	res := h.pushV(1, cmd)[0]
	cs := conflictsOf(t, res)
	if res.Status != StatusApplied || len(cs) != 1 {
		t.Fatalf("result %+v conflicts %v", res, cs)
	}
	want := M{"rule": "unknown_column", "row_table": "areas", "row_id": "a", "op": "patch",
		"detail": M{"color": "blue"}, "command": roundTrip(cmd)}
	for k, v := range want {
		if !reflect.DeepEqual(cs[0][k], v) {
			t.Errorf("conflict %s = %v, want %v", k, cs[0][k], v)
		}
	}
	if r := h.row("areas", "a"); r["notes"] != "n" {
		t.Fatalf("the rest of the patch did not apply: %v", r)
	}

	cmd = put("labels", "l", M{"name": "L"})
	res = h.pushV(1, cmd)[0]
	if res.Status != StatusApplied {
		t.Fatalf("stale unknown table: %+v", res)
	}
	h.wantConflict(res, cmd, "unknown_table", M{"table": "labels"})
	if len(writes(t, res)) != 1 {
		t.Fatal("dropped command wrote rows")
	}

	// unknown_column comes after missing_row and before placement rules.
	if got := rulesOf(t, h.pushV(1, patch("areas", "ghost", M{"color": "red"}))[0]); !slices.Equal(got,
		[]string{"missing_row"}) {
		t.Errorf("missing row with a dropped column: %v", got)
	}
	h.apply(task("p", "P", nil))
	h.apply(del("items", "p"))
	res = h.pushV(1, task("c", "C", M{"parent_id": "p", "estimate": 3}))[0]
	if got := rulesOf(t, res); !slices.Equal(got, []string{"unknown_column", "placement_trashed"}) {
		t.Errorf("stale put: %v", got)
	}
	if d := conflictsOf(t, res)[0]["detail"]; !reflect.DeepEqual(d, M{"estimate": float64(3)}) {
		t.Errorf("dropped values %v", d)
	}
}

func TestCurrentVersionRejectsUnknownNames(t *testing.T) {
	h := newV2Harness(t)
	h.apply(put("areas", "a", M{"name": "A"}))
	before := h.changeCount()
	for _, c := range []struct {
		cmd  M
		code string
	}{
		{patch("areas", "a", M{"color": "blue"}), "unknown_column"},
		{patch("areas", "a", M{"body": "old name"}), "unknown_column"},
		{put("views", "v", M{"name": "V", "scope": M{"type": "all"}}), "unknown_table"},
		{put("labels", "l", M{"name": "L"}), "unknown_table"},
	} {
		if code := h.rejectCode(c.cmd); code != c.code {
			t.Errorf("%v: %s, want %s", c.cmd, code, c.code)
		}
	}
	// A stale batch still gets hard rejects for malformed values.
	if res := h.pushV(1, patch("areas", "a", M{"body": 5}))[0]; res.Status != StatusRejected ||
		res.Error.Code != "bad_value" {
		t.Errorf("stale bad value: %+v", res)
	}
	if h.changeCount() != before {
		t.Fatal("rejects were logged")
	}
}
