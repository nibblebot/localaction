package command

import (
	"reflect"
	"testing"
)

// writes lists the tables and ids a change wrote, in order.
func writes(t *testing.T, res Result) []string {
	t.Helper()
	var out []string
	for _, r := range changeRows(t, res) {
		out = append(out, r.Table+"/"+r.ID)
	}
	return out
}

func conflictID(res Result, n int) string {
	return "conflicts/c" + itoa(res.Seq) + "-" + itoa(int64(n))
}

func TestPlacementTrashed(t *testing.T) {
	h := newHarness(t)
	h.apply(put("areas", "ar", M{"name": "A"}))
	h.apply(task("p", "P", nil))
	h.apply(del("items", "p"))

	cmd := task("c", "C", M{"parent_id": "p", "position": "a3"})
	res := h.apply(cmd)
	h.wantConflict(res, cmd, "placement_trashed", M{"parent_id": "p"})
	if got := writes(t, res); !reflect.DeepEqual(got, []string{"items/c", conflictID(res, 0)}) {
		t.Fatalf("write order %v", got)
	}
	if r := h.row("items", "c"); r["parent_id"] != nil || r["area_id"] != nil || r["position"] != "a3" {
		t.Fatalf("created %v, want an Inbox root keeping its position", r)
	}

	h.apply(del("areas", "ar"))
	cmd = put("items", "pr", M{"kind": "project", "title": "P", "area_id": "ar"})
	res = h.apply(cmd)
	h.wantConflict(res, cmd, "placement_trashed", M{"area_id": "ar"})
	if r := h.row("items", "pr"); r["area_id"] != nil || r["position"] != "a4" {
		t.Fatalf("created %v, want an Inbox root appended after a3", r)
	}

	// A live parent whose root's area is deleted is in Trash too.
	h.apply(put("areas", "ar2", M{"name": "B"}))
	h.apply(task("r", "R", M{"area_id": "ar2"}))
	h.apply(del("areas", "ar2"))
	cmd = task("rc", "RC", M{"parent_id": "r"})
	h.wantConflict(h.apply(cmd), cmd, "placement_trashed", M{"parent_id": "r"})
}

func TestPlacementMissing(t *testing.T) {
	h := newHarness(t)
	cmd := task("c", "C", M{"parent_id": "ghost"})
	h.wantConflict(h.apply(cmd), cmd, "placement_missing", M{"parent_id": "ghost"})
	cmd = task("r", "R", M{"area_id": "ghost"})
	h.wantConflict(h.apply(cmd), cmd, "placement_missing", M{"area_id": "ghost"})
	for _, id := range []string{"c", "r"} {
		if r := h.row("items", id); r["parent_id"] != nil || r["area_id"] != nil {
			t.Fatalf("%s: %v, want an Inbox root", id, r)
		}
	}
}

func TestMoveRulesAreNoOps(t *testing.T) {
	h := newHarness(t)
	h.apply(put("areas", "dar", M{"name": "Gone"}))
	h.apply(del("areas", "dar"))
	h.apply(put("items", "pr", M{"kind": "project", "title": "P"}))
	h.apply(task("a", "A", nil))
	h.apply(task("b", "B", M{"parent_id": "a"}))
	h.apply(task("c", "C", M{"parent_id": "b"}))
	h.apply(task("t", "T", nil))
	h.apply(task("dt", "D", nil))
	h.apply(del("items", "dt"))
	h.tick()

	cases := []struct {
		cmd    M
		rule   string
		detail M
	}{
		{moveItem("t", "dt", nil, "a9"), "move_target_trashed", M{"parent_id": "dt", "area_id": nil, "position": "a9"}},
		{moveItem("t", nil, "dar"), "move_target_trashed", M{"parent_id": nil, "area_id": "dar"}},
		{moveItem("t", "ghost", nil), "move_target_missing", M{"parent_id": "ghost", "area_id": nil}},
		{moveItem("t", nil, "ghost"), "move_target_missing", M{"parent_id": nil, "area_id": "ghost"}},
		{moveItem("a", "c", nil), "move_cycle", M{"parent_id": "c", "area_id": nil}},
		{moveItem("a", "b", nil, "a1"), "move_cycle", M{"parent_id": "b", "area_id": nil, "position": "a1"}},
		{moveItem("pr", "t", nil), "project_not_nestable", M{"parent_id": "t", "area_id": nil}},
	}
	for _, c := range cases {
		id := c.cmd["id"].(string)
		before := h.row("items", id)
		res := h.apply(c.cmd)
		h.wantConflict(res, c.cmd, c.rule, c.detail)
		if got := writes(t, res); len(got) != 1 {
			t.Errorf("%v wrote %v, want only the conflict", c.cmd, got)
		}
		if !reflect.DeepEqual(h.row("items", id), before) {
			t.Errorf("%v changed the item", c.cmd)
		}
	}

	// A project may move between roots.
	if got := rulesOf(t, h.apply(moveItem("pr", nil, nil))); len(got) != 0 {
		t.Fatalf("project to Inbox: %v", got)
	}
}

func TestConvertNotRoot(t *testing.T) {
	h := newHarness(t)
	h.apply(task("p", "P", nil))
	h.apply(task("c", "C", M{"parent_id": "p"}))
	cmd := patch("items", "c", M{"kind": "project", "title": "C2"})
	res := h.apply(cmd)
	h.wantConflict(res, cmd, "convert_not_root", M{"kind": "project"})
	if got := writes(t, res); !reflect.DeepEqual(got, []string{"items/c", conflictID(res, 0)}) {
		t.Fatalf("writes %v", got)
	}
	if r := h.row("items", "c"); r["kind"] != "task" || r["title"] != "C2" {
		t.Fatalf("row %v: kind must stay, title must apply", r)
	}
	if got := rulesOf(t, h.apply(patch("items", "p", M{"kind": "project"}))); len(got) != 0 {
		t.Fatalf("root conversion: %v", got)
	}
	if h.row("items", "p")["kind"] != "project" {
		t.Fatal("root task did not convert")
	}
}

func TestAssigneeUnavailable(t *testing.T) {
	h := newHarness(t)
	h.apply(put("people", "gone", M{"name": "G"}))
	h.apply(del("people", "gone"))
	h.apply(put("people", "ok", M{"name": "O"}))

	cmd := task("t1", "T", M{"assignee_id": "gone"})
	h.wantConflict(h.apply(cmd), cmd, "assignee_unavailable", M{"assignee_id": "gone"})
	cmd = task("t2", "T", M{"assignee_id": "ghost"})
	h.wantConflict(h.apply(cmd), cmd, "assignee_unavailable", M{"assignee_id": "ghost"})
	for _, id := range []string{"t1", "t2"} {
		if r := h.row("items", id); r["assignee_id"] != nil {
			t.Fatalf("%s assigned %v", id, r["assignee_id"])
		}
	}

	h.apply(patch("items", "t1", M{"assignee_id": "ok"}))
	cmd = patch("items", "t1", M{"assignee_id": "gone", "title": "T2"})
	h.wantConflict(h.apply(cmd), cmd, "assignee_unavailable", M{"assignee_id": "gone"})
	if r := h.row("items", "t1"); r["assignee_id"] != "ok" || r["title"] != "T2" {
		t.Fatalf("patch kept %v: assignee must stay, title must apply", r)
	}

	// A patch whose only column is dropped writes nothing but the conflict.
	updated := h.row("items", "t1")["updated_at"]
	h.tick()
	cmd = patch("items", "t1", M{"assignee_id": "ghost"})
	res := h.apply(cmd)
	h.wantConflict(res, cmd, "assignee_unavailable", M{"assignee_id": "ghost"})
	if len(writes(t, res)) != 1 || h.row("items", "t1")["updated_at"] != updated {
		t.Fatal("an emptied patch touched the row")
	}
}

func TestEditInTrash(t *testing.T) {
	h := newHarness(t)
	h.apply(put("areas", "ar", M{"name": "A"}))
	h.apply(put("areas", "ar2", M{"name": "B"}))
	h.apply(put("people", "pe", M{"name": "P"}))
	h.apply(task("d", "D", nil))
	h.apply(task("p", "P", nil))
	h.apply(task("c", "C", M{"parent_id": "p"}))
	for _, tr := range [][2]string{{"items", "d"}, {"items", "p"}, {"areas", "ar"}, {"people", "pe"},
		{"views", "today"}} {
		h.apply(del(tr[0], tr[1]))
	}

	cases := []M{
		patch("items", "d", M{"title": "D2"}),
		moveItem("d", nil, "ar2", "a5"),
		patch("items", "c", M{"body": "inherited"}),
		patch("areas", "ar", M{"name": "A2"}),
		M{"op": "move", "table": "areas", "id": "ar", "position": "Zz"},
		patch("people", "pe", M{"name": "P2"}),
		M{"op": "move", "table": "views", "id": "today", "position": "Zz"},
	}
	for _, cmd := range cases {
		res := h.apply(cmd)
		h.wantConflict(res, cmd, "edit_in_trash", M{})
		rows := changeRows(t, res)
		if len(rows) != 2 || rows[0].ID != cmd["id"] {
			t.Fatalf("%v rows %+v", cmd, rows)
		}
	}
	if r := h.row("items", "d"); r["title"] != "D2" || r["area_id"] != "ar2" || r["deleted_at"] == nil {
		t.Fatalf("deleted item %v: edits must apply and it must stay in Trash", r)
	}
	if r := h.row("items", "c"); r["body"] != "inherited" {
		t.Fatalf("inherited-Trash item %v", r)
	}

	// Moving an item out from under a deleted parent takes it out of Trash: nothing to flag.
	if got := rulesOf(t, h.apply(moveItem("c", nil, nil))); len(got) != 0 {
		t.Fatalf("move out of Trash flagged %v", got)
	}
}

func TestRestoreToInbox(t *testing.T) {
	h := newHarness(t)
	h.apply(task("p", "P", nil))
	h.apply(task("c", "C", M{"parent_id": "p"}))
	h.apply(del("items", "c"))
	h.apply(del("items", "p"))
	restoredAt := h.tick()
	cmd := restore("items", "c")
	res := h.apply(cmd)
	h.wantConflict(res, cmd, "restore_to_inbox", M{"parent_id": "p", "area_id": nil, "position": "a0"})
	if got := writes(t, res); !reflect.DeepEqual(got, []string{"items/c", conflictID(res, 0)}) {
		t.Fatalf("writes %v", got)
	}
	if r := h.row("items", "c"); r["parent_id"] != nil || r["area_id"] != nil || r["position"] != "a1" ||
		r["deleted_at"] != nil || r["updated_at"] != restoredAt {
		t.Fatalf("restored %v, want a live Inbox root after p", r)
	}

	h.apply(put("areas", "ar", M{"name": "A"}))
	h.apply(task("r", "R", M{"area_id": "ar", "position": "a7"}))
	h.apply(del("items", "r"))
	h.apply(del("areas", "ar"))
	cmd = restore("items", "r")
	h.wantConflict(h.apply(cmd), cmd, "restore_to_inbox", M{"parent_id": nil, "area_id": "ar", "position": "a7"})
	if r := h.row("items", "r"); r["area_id"] != nil || r["deleted_at"] != nil {
		t.Fatalf("restored %v", r)
	}

	// With a live parent the item is restored in place.
	h.apply(task("q", "Q", nil))
	h.apply(task("qc", "QC", M{"parent_id": "q"}))
	h.apply(del("items", "qc"))
	if got := rulesOf(t, h.apply(restore("items", "qc"))); len(got) != 0 {
		t.Fatalf("restore under a live parent: %v", got)
	}
	if h.row("items", "qc")["parent_id"] != "q" {
		t.Fatal("restore moved the item")
	}
}

func TestMissingRow(t *testing.T) {
	h := newHarness(t)
	for _, cmd := range []M{
		patch("items", "ghost", M{"title": "x"}),
		moveItem("ghost", nil, nil),
		M{"op": "move", "table": "areas", "id": "ghost", "position": "a0"},
		del("people", "ghost"),
		restore("views", "ghost"),
		del("conflicts", "ghost"),
	} {
		res := h.apply(cmd)
		h.wantConflict(res, cmd, "missing_row", M{})
		if len(writes(t, res)) != 1 {
			t.Errorf("%v wrote more than the conflict", cmd)
		}
	}
}

func TestRowExists(t *testing.T) {
	h := newHarness(t)
	h.apply(put("areas", "a", M{"name": "A"}))
	before := h.row("areas", "a")
	h.tick()
	cmd := put("areas", "a", M{"name": "Other", "color": "blue"})
	res := h.apply(cmd)
	h.wantConflict(res, cmd, "row_exists", M{"name": "Other", "color": "blue"})
	if len(writes(t, res)) != 1 || !reflect.DeepEqual(h.row("areas", "a"), before) {
		t.Fatal("row_exists changed the row")
	}
}

func TestConflictPrecedence(t *testing.T) {
	h := newHarness(t)
	h.apply(task("p", "P", nil))
	h.apply(task("c", "C", M{"parent_id": "p"}))
	h.apply(del("items", "p"))
	h.apply(task("x", "X", nil))
	h.apply(task("y", "Y", M{"parent_id": "x"}))
	h.apply(del("items", "x"))
	h.apply(put("items", "pr", M{"kind": "project", "title": "PR"}))

	cases := []struct {
		name  string
		cmd   M
		rules []string
	}{
		{"missing_row ends evaluation", patch("items", "ghost", M{"kind": "project", "assignee_id": "nobody"}),
			[]string{"missing_row"}},
		{"row_exists ends evaluation", task("c", "C", M{"parent_id": "ghost", "assignee_id": "nobody"}),
			[]string{"row_exists"}},
		{"placement before assignee", task("n", "N", M{"parent_id": "p", "assignee_id": "nobody"}),
			[]string{"placement_trashed", "assignee_unavailable"}},
		{"convert and assignee before edit_in_trash",
			patch("items", "c", M{"kind": "project", "assignee_id": "nobody", "title": "C2"}),
			[]string{"convert_not_root", "assignee_unavailable", "edit_in_trash"}},
		{"project_not_nestable before missing target", moveItem("pr", "ghost", nil),
			[]string{"project_not_nestable"}},
		{"cycle before trashed target", moveItem("x", "y", nil), []string{"move_cycle"}},
	}
	for _, c := range cases {
		res := h.apply(c.cmd)
		if got := rulesOf(t, res); !reflect.DeepEqual(got, c.rules) {
			t.Errorf("%s: rules %v, want %v", c.name, got, c.rules)
		}
		for n, cf := range conflictsOf(t, res) {
			if want := "c" + itoa(res.Seq) + "-" + itoa(int64(n)); cf["id"] != want {
				t.Errorf("%s: conflict id %v, want %s", c.name, cf["id"], want)
			}
		}
	}
}
