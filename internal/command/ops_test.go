package command

import (
	"reflect"
	"testing"
)

func put(table, id string, values M) M {
	return M{"op": "put", "table": table, "id": id, "values": values}
}

func patch(table, id string, values M) M {
	return M{"op": "patch", "table": table, "id": id, "values": values}
}

func moveItem(id string, parent, area any, pos ...string) M {
	m := M{"op": "move", "table": "items", "id": id, "parent_id": parent, "area_id": area}
	if len(pos) > 0 {
		m["position"] = pos[0]
	}
	return m
}

func del(table, id string) M     { return M{"op": "delete", "table": table, "id": id} }
func restore(table, id string) M { return M{"op": "restore", "table": table, "id": id} }

func task(id, title string, extra M) M {
	v := M{"title": title}
	for k, x := range extra {
		v[k] = x
	}
	return put("items", id, v)
}

func TestPutDefaultsEveryTable(t *testing.T) {
	h := newHarness(t)
	ts := h.stamp()
	cases := []struct {
		cmd  M
		want M
	}{
		{put("areas", "a1", M{"name": "Home"}), M{
			"id": "a1", "name": "Home", "body": "", "color": nil, "icon": nil, "parent_id": nil,
			"position":   "a0",
			"created_at": ts, "updated_at": ts, "deleted_at": nil,
		}},
		{put("people", "p1", M{"name": "Ana"}), M{
			"id": "p1", "name": "Ana", "avatar": nil, "created_at": ts, "updated_at": ts, "deleted_at": nil,
		}},
		{task("t1", "Buy paint", nil), M{
			"id": "t1", "title": "Buy paint", "body": "", "position": "a0",
			"area_id": nil, "parent_id": nil, "status": "open", "completed_at": nil, "date": nil,
			"assignee_id": nil, "created_at": ts, "updated_at": ts, "deleted_at": nil,
		}},
		{put("views", "v1", M{"name": "Mine", "scope": M{"type": "person", "id": "p1"}}), M{
			"id": "v1", "name": "Mine", "position": "a5", "scope": M{"id": "p1", "type": "person"},
			"filter": M{}, "group_by": "none", "sort": "position",
			"created_at": ts, "updated_at": ts, "deleted_at": nil,
		}},
	}
	for _, c := range cases {
		res := h.apply(c.cmd)
		rows := changeRows(t, res)
		if len(rows) != 1 || !reflect.DeepEqual(rows[0].Row, c.want) {
			t.Errorf("%v: change rows %+v\nwant %v", c.cmd, rows, c.want)
		}
		if got := h.row(rows[0].Table, rows[0].ID); !reflect.DeepEqual(got, c.want) {
			t.Errorf("%v: stored %v", c.cmd, got)
		}
	}
	if code := h.rejectCode(put("conflicts", "c1", M{"rule": "x"})); code != "bad_command" {
		t.Errorf("put conflicts: %s", code)
	}
}

func TestPutWithEveryColumn(t *testing.T) {
	h := newHarness(t)
	h.apply(put("areas", "ar", M{"name": "Work", "body": "notes", "color": "blue", "position": "Zz"}))
	h.apply(put("people", "p1", M{"name": "Ana", "avatar": "data:image/png;base64,iVBORw0KGgo="}))
	h.apply(task("r", "R", M{"area_id": "ar"}))
	h.apply(put("items", "t1", M{
		"title": "T", "body": "b", "status": "backlog", "date": "2026-02-28",
		"assignee_id": "p1", "parent_id": "r", "position": "a0V",
	}))
	h.apply(put("views", "v1", M{
		"name": "V", "scope": M{"type": "all"}, "position": "a2V", "group_by": "date", "sort": "-date",
		"filter": M{"status": []any{"open"}, "date": M{"from": "today-3", "to": "week_end"},
			"assignee": []any{"p1"}, "text": "paint"},
	}))
	if p1 := h.row("people", "p1"); p1["avatar"] != "data:image/png;base64,iVBORw0KGgo=" {
		t.Errorf("person %v", p1)
	}
	ar, t1, v1 := h.row("areas", "ar"), h.row("items", "t1"), h.row("views", "v1")
	if ar["color"] != "blue" || ar["body"] != "notes" || ar["position"] != "Zz" {
		t.Errorf("area %v", ar)
	}
	if t1["status"] != "backlog" || t1["date"] != "2026-02-28" || t1["assignee_id"] != "p1" ||
		t1["parent_id"] != "r" || t1["area_id"] != nil || t1["position"] != "a0V" {
		t.Errorf("task %v", t1)
	}
	if v1["group_by"] != "date" || v1["sort"] != "-date" || v1["filter"].(M)["text"] != "paint" {
		t.Errorf("view %v", v1)
	}
}

func TestPatchEveryTable(t *testing.T) {
	h := newHarness(t)
	h.apply(put("areas", "ar", M{"name": "A"}))
	h.apply(put("people", "p1", M{"name": "Ana"}))
	h.apply(put("people", "p2", M{"name": "Bo"}))
	h.apply(task("t1", "T", nil))
	h.apply(put("views", "v1", M{"name": "V", "scope": M{"type": "all"}}))
	created := h.stamp()
	ts := h.tick()

	h.apply(patch("areas", "ar", M{"name": "Area", "body": "b", "color": "pink", "icon": "star"}))
	h.apply(patch("areas", "ar", M{"color": nil}))
	h.apply(patch("people", "p1", M{"name": "Ana B", "avatar": "data:image/jpeg;base64,/9j/4AAQ"}))
	h.apply(patch("people", "p2", M{"avatar": "data:image/webp;base64,UklGRg=="}))
	h.apply(patch("people", "p2", M{"avatar": nil}))
	h.apply(patch("items", "t1", M{"title": "T2", "body": "x", "date": "2026-12-24", "assignee_id": "p2"}))
	h.apply(patch("views", "v1", M{"name": "V2", "scope": M{"type": "inbox"}, "filter": M{"date": "none"},
		"group_by": "assignee", "sort": "title"}))

	ar := h.row("areas", "ar")
	if ar["name"] != "Area" || ar["body"] != "b" || ar["color"] != nil || ar["icon"] != "star" ||
		ar["updated_at"] != ts || ar["created_at"] != created {
		t.Errorf("area %v", ar)
	}
	if p := h.row("people", "p1"); p["name"] != "Ana B" || p["avatar"] != "data:image/jpeg;base64,/9j/4AAQ" {
		t.Errorf("person %v", p)
	}
	if p := h.row("people", "p2"); p["avatar"] != nil {
		t.Errorf("person %v", p)
	}
	it := h.row("items", "t1")
	if it["title"] != "T2" || it["body"] != "x" || it["date"] != "2026-12-24" || it["assignee_id"] != "p2" {
		t.Errorf("item %v", it)
	}
	v := h.row("views", "v1")
	if v["name"] != "V2" || !reflect.DeepEqual(v["scope"], M{"type": "inbox"}) ||
		!reflect.DeepEqual(v["filter"], M{"date": "none"}) || v["group_by"] != "assignee" || v["sort"] != "title" {
		t.Errorf("view %v", v)
	}
	if code := h.rejectCode(patch("conflicts", "c1", M{"rule": "x"})); code != "bad_command" {
		t.Errorf("patch conflicts: %s", code)
	}
}

func TestMoveEveryTable(t *testing.T) {
	h := newHarness(t)
	h.apply(put("areas", "a1", M{"name": "A"}))
	h.apply(put("areas", "a2", M{"name": "B"}))
	h.apply(task("r", "R", nil))
	h.apply(task("t1", "T", nil))
	ts := h.tick()

	h.apply(M{"op": "move", "table": "areas", "id": "a2", "position": "Zz"})
	if a := h.row("areas", "a2"); a["position"] != "Zz" || a["updated_at"] != ts {
		t.Errorf("area %v", a)
	}
	h.apply(M{"op": "move", "table": "views", "id": "trash", "position": "Zz"})
	if v := h.row("views", "trash"); v["position"] != "Zz" {
		t.Errorf("view %v", v)
	}
	h.apply(moveItem("r", nil, "a1"))
	if r := h.row("items", "r"); r["area_id"] != "a1" || r["parent_id"] != nil {
		t.Errorf("root %v", r)
	}
	h.apply(moveItem("t1", "r", nil, "a5"))
	if it := h.row("items", "t1"); it["parent_id"] != "r" || it["area_id"] != nil || it["position"] != "a5" {
		t.Errorf("task %v", it)
	}
	h.apply(moveItem("t1", nil, nil))
	if it := h.row("items", "t1"); it["parent_id"] != nil || it["area_id"] != nil {
		t.Errorf("task back in Inbox %v", it)
	}
	for _, cmd := range []M{
		{"op": "move", "table": "people", "id": "p1", "position": "a0"},
		{"op": "move", "table": "conflicts", "id": "c1", "position": "a0"},
	} {
		if code := h.rejectCode(cmd); code != "bad_command" {
			t.Errorf("%v: %s", cmd, code)
		}
	}
}

func TestDeleteRestoreEveryTable(t *testing.T) {
	h := newHarness(t)
	h.apply(put("areas", "ar", M{"name": "A"}))
	h.apply(put("people", "p1", M{"name": "Ana"}))
	h.apply(task("t1", "T", nil))
	h.apply(put("views", "v1", M{"name": "V", "scope": M{"type": "all"}}))
	missing := h.apply(patch("items", "nope", M{"title": "x"}))
	conflictID := conflictsOf(t, missing)[0]["id"].(string)

	for _, tr := range [][2]string{{"areas", "ar"}, {"people", "p1"}, {"items", "t1"}, {"views", "v1"},
		{"conflicts", conflictID}} {
		deletedAt := h.tick()
		res := h.apply(del(tr[0], tr[1]))
		if r := h.row(tr[0], tr[1]); r["deleted_at"] != deletedAt || r["updated_at"] != deletedAt {
			t.Errorf("delete %v: %v", tr, r)
		}
		if rows := changeRows(t, res); len(rows) != 1 || rows[0].Row["deleted_at"] != deletedAt {
			t.Errorf("delete %v rows %+v", tr, rows)
		}

		// Deleting again is a no-op that is still logged, keeping the first deletion time.
		h.tick()
		again := h.apply(del(tr[0], tr[1]))
		if len(changeRows(t, again)) != 0 || h.row(tr[0], tr[1])["deleted_at"] != deletedAt {
			t.Errorf("second delete of %v changed something", tr)
		}

		restoredAt := h.tick()
		h.apply(restore(tr[0], tr[1]))
		if r := h.row(tr[0], tr[1]); r["deleted_at"] != nil || r["updated_at"] != restoredAt {
			t.Errorf("restore %v: %v", tr, r)
		}
		noop := h.apply(restore(tr[0], tr[1]))
		if len(changeRows(t, noop)) != 0 || h.row(tr[0], tr[1])["updated_at"] != restoredAt {
			t.Errorf("restore of a live %v wrote rows", tr)
		}
	}
}

func TestAppendPositions(t *testing.T) {
	h := newHarness(t)
	for _, id := range []string{"a1", "a2", "a3"} {
		h.apply(put("areas", id, M{"name": id}))
	}
	for id, want := range map[string]string{"a1": "a0", "a2": "a1", "a3": "a2"} {
		if got := h.row("areas", id)["position"]; got != want {
			t.Errorf("area %s position %v, want %s", id, got, want)
		}
	}
	h.apply(put("views", "v1", M{"name": "V", "scope": M{"type": "all"}}))
	if got := h.row("views", "v1")["position"]; got != "a5" {
		t.Errorf("view after seeds at %v, want a5", got)
	}

	// Inbox roots, an area's roots, and a parent's children are separate sibling lists.
	h.apply(task("i1", "I1", nil))
	h.apply(task("i2", "I2", M{"position": "a5"}))
	h.apply(task("i3", "I3", nil))
	h.apply(task("r1", "R1", M{"area_id": "a1"}))
	h.apply(task("c1", "C1", M{"parent_id": "i1"}))
	h.apply(task("c2", "C2", M{"parent_id": "i1"}))
	want := map[string]string{"i1": "a0", "i2": "a5", "i3": "a6", "r1": "a0", "c1": "a0", "c2": "a1"}
	for id, w := range want {
		if got := h.row("items", id)["position"]; got != w {
			t.Errorf("item %s position %v, want %s", id, got, w)
		}
	}

	// Deleted siblings still count.
	h.apply(del("items", "i3"))
	h.apply(task("i4", "I4", nil))
	if got := h.row("items", "i4")["position"]; got != "a7" {
		t.Errorf("append after a deleted sibling: %v, want a7", got)
	}

	// A move without position appends to the end of the target siblings, ignoring itself.
	h.apply(moveItem("i1", nil, "a1"))
	if got := h.row("items", "i1")["position"]; got != "a1" {
		t.Errorf("move append into a1: %v, want a1", got)
	}
	// Appending ignores the moved item's own key, so re-appending the last item is stable.
	h.apply(moveItem("i2", nil, nil))
	if got := h.row("items", "i2")["position"]; got != "a8" {
		t.Errorf("move to the end of its own list: %v, want a8", got)
	}
	h.apply(moveItem("i2", nil, nil))
	if got := h.row("items", "i2")["position"]; got != "a8" {
		t.Errorf("re-append of the last item: %v, want a8", got)
	}
}

func TestCompletedAt(t *testing.T) {
	h := newHarness(t)
	created := h.stamp()
	h.apply(task("t1", "T", M{"status": "done"}))
	if r := h.row("items", "t1"); r["completed_at"] != created {
		t.Fatalf("put done: %v", r)
	}
	h.tick()
	h.apply(patch("items", "t1", M{"status": "done"}))
	if r := h.row("items", "t1"); r["completed_at"] != created {
		t.Errorf("done again re-stamped: %v", r["completed_at"])
	}
	h.tick()
	h.apply(patch("items", "t1", M{"status": "open"}))
	if r := h.row("items", "t1"); r["completed_at"] != nil {
		t.Errorf("reopen kept completed_at %v", r["completed_at"])
	}
	doneAt := h.tick()
	h.apply(patch("items", "t1", M{"status": "done"}))
	if r := h.row("items", "t1"); r["completed_at"] != doneAt {
		t.Errorf("complete: %v, want %s", r["completed_at"], doneAt)
	}
	h.apply(patch("items", "t1", M{"status": "backlog"}))
	if r := h.row("items", "t1"); r["completed_at"] != nil || r["status"] != "backlog" {
		t.Errorf("backlog: %v", r)
	}
	h.apply(patch("items", "t1", M{"title": "renamed"}))
	if r := h.row("items", "t1"); r["completed_at"] != nil {
		t.Errorf("title patch touched completed_at")
	}
}

// Deleting an area sends its contents to Trash without touching their rows; restoring it brings
// them back. Edits in between are applied and flagged.
func TestAreaDeleteHidesContentsAndRestoreBringsThemBack(t *testing.T) {
	h := newHarness(t)
	h.apply(put("areas", "ar", M{"name": "A"}))
	h.apply(task("r", "R", M{"area_id": "ar"}))
	h.apply(task("t1", "T", M{"parent_id": "r"}))
	before := h.row("items", "t1")

	h.tick()
	res := h.apply(del("areas", "ar"))
	if rows := changeRows(t, res); len(rows) != 1 || rows[0].Table != "areas" {
		t.Fatalf("area delete wrote %+v", rows)
	}
	if !reflect.DeepEqual(h.row("items", "t1"), before) {
		t.Fatal("area delete touched its contents")
	}
	h.tick()
	edit := h.apply(patch("items", "t1", M{"title": "T2"}))
	if got := rulesOf(t, edit); !reflect.DeepEqual(got, []string{"edit_in_trash"}) {
		t.Fatalf("edit of an item in a deleted area: %v", got)
	}
	if h.row("items", "t1")["title"] != "T2" {
		t.Fatal("edit in Trash was not applied")
	}

	h.apply(restore("areas", "ar"))
	if got := rulesOf(t, h.apply(patch("items", "t1", M{"title": "T3"}))); len(got) != 0 {
		t.Fatalf("after restore the item still counts as in Trash: %v", got)
	}
	if r := h.row("items", "t1"); r["parent_id"] != "r" || r["deleted_at"] != nil {
		t.Fatalf("restored contents %v", r)
	}
}
