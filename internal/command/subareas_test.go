package command

import "testing"

func moveArea(id string, parent any, pos string) M {
	return M{"op": "move", "table": "areas", "id": id, "parent_id": parent, "position": pos}
}

func TestSubAreaPutAndMove(t *testing.T) {
	h := newHarness(t)
	h.apply(put("areas", "home", M{"name": "Home"}))
	h.apply(put("areas", "work", M{"name": "Work"}))
	h.apply(put("areas", "garden", M{"name": "Garden", "parent_id": "home"}))
	h.apply(put("areas", "kitchen", M{"name": "Kitchen", "parent_id": "home"}))
	if g, k := h.row("areas", "garden"), h.row("areas", "kitchen"); g["parent_id"] != "home" ||
		g["position"] != "a0" || k["position"] != "a1" {
		t.Fatalf("sub-areas append among their own siblings: %v %v", g, k)
	}
	// Tasks live in a sub-area like in any area.
	if res := h.apply(task("t", "Weed", M{"area_id": "garden"})); len(rulesOf(t, res)) != 0 {
		t.Fatalf("task in a sub-area: %v", rulesOf(t, res))
	}

	// Moving a sub-area to another top-level area, then to the top level.
	h.apply(moveArea("kitchen", "work", "a0"))
	if k := h.row("areas", "kitchen"); k["parent_id"] != "work" || k["position"] != "a0" {
		t.Fatalf("kitchen %v", k)
	}
	h.apply(moveArea("kitchen", nil, "a5"))
	if k := h.row("areas", "kitchen"); k["parent_id"] != nil || k["position"] != "a5" {
		t.Fatalf("kitchen at the top level %v", k)
	}
	// A move without parent_id reorders in place.
	h.apply(M{"op": "move", "table": "areas", "id": "garden", "position": "Zz"})
	if g := h.row("areas", "garden"); g["parent_id"] != "home" || g["position"] != "Zz" {
		t.Fatalf("garden %v", g)
	}
}

func TestAreaTooDeep(t *testing.T) {
	h := newHarness(t)
	h.apply(put("areas", "home", M{"name": "Home"}))
	h.apply(put("areas", "work", M{"name": "Work"}))
	h.apply(put("areas", "garden", M{"name": "Garden", "parent_id": "home"}))
	h.tick()

	// A third level on create lands at the top level.
	cmd := put("areas", "beds", M{"name": "Beds", "parent_id": "garden", "position": "a3"})
	h.wantConflict(h.apply(cmd), cmd, "area_too_deep", M{"parent_id": "garden"})
	if b := h.row("areas", "beds"); b["parent_id"] != nil || b["position"] != "a3" {
		t.Fatalf("beds %v, want a top-level area keeping its position", b)
	}

	// Moves that would nest three levels are no-ops: under a sub-area, or an area with sub-areas.
	for _, cmd := range []M{moveArea("work", "garden", "a0"), moveArea("home", "work", "a0")} {
		before := h.row("areas", cmd["id"].(string))
		res := h.apply(cmd)
		detail := M{"parent_id": cmd["parent_id"], "position": cmd["position"]}
		h.wantConflict(res, cmd, "area_too_deep", detail)
		if len(writes(t, res)) != 1 {
			t.Fatalf("%v wrote %v", cmd, writes(t, res))
		}
		if after := h.row("areas", cmd["id"].(string)); after["parent_id"] != before["parent_id"] {
			t.Fatalf("%v moved the area: %v", cmd, after)
		}
	}
	// Moving under one's own sub-area is too deep, never a cycle.
	cmd = moveArea("home", "garden", "a0")
	h.wantConflict(h.apply(cmd), cmd, "area_too_deep", M{"parent_id": "garden", "position": "a0"})

	// A deleted sub-area does not pin its parent: home can nest once garden is deleted.
	h.apply(del("areas", "garden"))
	if res := h.apply(moveArea("home", "work", "a0")); len(rulesOf(t, res)) != 0 {
		t.Fatalf("home under work: %v", rulesOf(t, res))
	}
	// Restoring garden would make a third level: it lands at the top level instead.
	h.tick()
	cmd = restore("areas", "garden")
	res := h.apply(cmd)
	h.wantConflict(res, cmd, "restore_to_top_level", M{"parent_id": "home", "position": "a0"})
	if g := h.row("areas", "garden"); g["parent_id"] != nil || g["deleted_at"] != nil ||
		g["position"] != "a4" {
		t.Fatalf("garden %v, want a live top-level area after beds", g)
	}
}

func TestSubAreaPlacementAndTrash(t *testing.T) {
	h := newHarness(t)
	h.apply(put("areas", "home", M{"name": "Home"}))
	h.apply(put("areas", "garden", M{"name": "Garden", "parent_id": "home"}))
	h.apply(task("t", "Weed", M{"area_id": "garden"}))
	h.apply(put("areas", "gone", M{"name": "Gone"}))
	h.apply(del("areas", "gone"))
	h.tick()

	cmd := put("areas", "x", M{"name": "X", "parent_id": "ghost"})
	h.wantConflict(h.apply(cmd), cmd, "placement_missing", M{"parent_id": "ghost"})
	cmd = put("areas", "y", M{"name": "Y", "parent_id": "gone"})
	h.wantConflict(h.apply(cmd), cmd, "placement_trashed", M{"parent_id": "gone"})
	cmd = moveArea("x", "ghost", "a0")
	h.wantConflict(h.apply(cmd), cmd, "move_target_missing", M{"parent_id": "ghost", "position": "a0"})
	cmd = moveArea("x", "gone", "a0")
	h.wantConflict(h.apply(cmd), cmd, "move_target_trashed", M{"parent_id": "gone", "position": "a0"})

	// Deleting the parent sends the sub-area and its tasks to Trash.
	h.apply(del("areas", "home"))
	cmd = patch("areas", "garden", M{"name": "Yard"})
	h.wantConflict(h.apply(cmd), cmd, "edit_in_trash", M{})
	cmd = task("u", "Mow", M{"area_id": "garden"})
	h.wantConflict(h.apply(cmd), cmd, "placement_trashed", M{"area_id": "garden"})
	cmd = patch("items", "t", M{"title": "Weed beds"})
	h.wantConflict(h.apply(cmd), cmd, "edit_in_trash", M{})

	// A sub-area deleted with its parent still in Trash is restored to the top level.
	h.apply(del("areas", "garden"))
	h.tick()
	cmd = restore("areas", "garden")
	h.wantConflict(h.apply(cmd), cmd, "restore_to_top_level", M{"parent_id": "home", "position": "a0"})
	if g := h.row("areas", "garden"); g["parent_id"] != nil {
		t.Fatalf("garden %v", g)
	}
	if got := rulesOf(t, h.apply(restore("areas", "home"))); len(got) != 0 {
		t.Fatalf("restore home: %v", got)
	}
}
