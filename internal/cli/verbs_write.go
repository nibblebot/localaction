package cli

import (
	"cmp"
	"slices"
	"strings"
)

func runAddArea(c *call) error {
	if err := c.argCount(1, -1); err != nil {
		return err
	}
	values := map[string]any{"name": strings.Join(c.args, " ")}
	if c.p.has("parent") {
		st, err := c.state()
		if err != nil {
			return err
		}
		parent, err := st.resolveIn(c.p.get("parent"), "--parent", "area")
		if err != nil {
			return err
		}
		if err := st.nestErr("", parent.row); err != nil {
			return err
		}
		values["parent_id"] = parent.id
	}
	if c.p.has("color") {
		values["color"] = c.p.get("color")
	}
	if c.p.has("icon") {
		values["icon"] = c.p.get("icon")
	}
	if c.p.has("body") {
		body, err := c.text("body")
		if err != nil {
			return err
		}
		values["body"] = body
	}
	return c.write([]*planned{{cmd: putCmd("areas", c.newID(1), values)}})
}

func runAddPerson(c *call) error {
	if err := c.argCount(1, -1); err != nil {
		return err
	}
	return c.write([]*planned{{cmd: putCmd("people", c.newID(1), map[string]any{"name": strings.Join(c.args, " ")})}})
}

// runAddTask serves `add task`.
func runAddTask(c *call) error {
	if err := c.argCount(1, -1); err != nil {
		return err
	}
	where, err := c.p.exclusive("parent", "area")
	if err != nil {
		return err
	}
	order, err := c.p.exclusive("before", "after")
	if err != nil {
		return err
	}
	values := map[string]any{"title": strings.Join(c.args, " "), "parent_id": nil, "area_id": nil}
	p := &planned{cmd: putCmd("items", c.newID(1), values)}
	if c.p.has("status") {
		values["status"] = c.p.get("status")
	}
	if c.p.has("date") {
		day, relative, err := parseDate("date", c.p.get("date"))
		if err != nil {
			return err
		}
		values["date"] = day
		if relative {
			p.derived = append(p.derived, "values.date")
		}
	}
	if c.p.has("body") {
		if values["body"], err = c.text("body"); err != nil {
			return err
		}
	}
	if where == "" && order == "" && !c.p.has("assignee") {
		return c.write([]*planned{p})
	}

	st, err := c.state()
	if err != nil {
		return err
	}
	if c.p.has("assignee") {
		t, err := st.resolveIn(c.p.get("assignee"), "--assignee", "person")
		if err != nil {
			return err
		}
		values["assignee_id"] = t.id
	}
	var at placement
	switch where {
	case "parent":
		t, err := st.resolveIn(c.p.get("parent"), "--parent", "task")
		if err != nil {
			return err
		}
		at.parent = t.id
	case "area":
		t, err := st.resolveIn(c.p.get("area"), "--area", "area")
		if err != nil {
			return err
		}
		at.area = t.id
	}
	values["parent_id"], values["area_id"] = at.values()
	if order == "" {
		return c.write([]*planned{p})
	}

	// --before/--after: a key next to the sibling, in its placement unless one was given.
	sib, err := st.resolveIn(c.p.get(order), "--"+order, "task")
	if err != nil {
		return err
	}
	if where == "" {
		p.derived = append(p.derived, "values.parent_id", "values.area_id")
	}
	p.derived = append(p.derived, "values.position")
	p.extends = true
	p.fill = func(cmd map[string]any) ([]map[string]any, error) {
		sibAt := placementOf(sib.row)
		if where != "" && sibAt != at {
			return nil, usageErr("--%s %s is not in the placement --%s names", order, sib.id, where)
		}
		ordered := keysOf(st.liveSiblings(sibAt, ""))
		index := slices.IndexFunc(ordered, func(k keyed) bool { return k.id == sib.id })
		if index < 0 {
			return nil, usageErr("--%s %s is in Trash", order, sib.id)
		}
		if order == "after" {
			index++
		}
		position, respace := keyAt(ordered, index)
		vals := cmd["values"].(map[string]any)
		vals["parent_id"], vals["area_id"] = sibAt.values()
		vals["position"] = position
		return itemMoves(sibAt, respace), nil
	}
	return c.write([]*planned{p})
}

// setFlags lists the row types each `set` flag applies to.
var setFlags = []struct {
	flags []string
	types []string
}{
	{[]string{"title", "name"}, []string{"area", "task", "person", "view"}},
	{[]string{"body"}, []string{"area", "task"}},
	{[]string{"color", "no-color"}, []string{"area"}},
	{[]string{"icon", "no-icon"}, []string{"area"}},
	{[]string{"avatar", "no-avatar"}, []string{"person"}},
	{[]string{"date", "no-date"}, []string{"task"}},
	{[]string{"assignee", "unassign"}, []string{"task"}},
	{[]string{"status"}, []string{"task"}},
}

func runSet(c *call) error {
	if err := c.argCount(1, 1); err != nil {
		return err
	}
	given := 0
	for _, g := range setFlags {
		flag, err := c.p.exclusive(g.flags...)
		if err != nil {
			return err
		}
		if flag != "" {
			given++
		}
	}
	if given == 0 {
		return usageErr("set needs at least one of --title/--name, --body, --color/--no-color, " +
			"--icon/--no-icon, --avatar/--no-avatar, --date/--no-date, --assignee/--unassign, --status")
	}
	st, err := c.state()
	if err != nil {
		return err
	}
	t, err := st.resolve(c.args[0])
	if err != nil {
		return err
	}
	typ := singular(t.table)
	for _, g := range setFlags {
		for _, f := range g.flags {
			if c.p.has(f) && !slices.Contains(g.types, typ) {
				return usageErr("--%s applies to a %s; %s is a %s", f, strings.Join(g.types, ", "), t.id, typ)
			}
		}
	}

	values := map[string]any{}
	p := &planned{cmd: patchCmd(t, values), subject: t.row}
	if name, err := c.p.exclusive("title", "name"); name != "" && err == nil {
		col := "name"
		if t.table == "items" {
			col = "title"
		}
		values[col] = c.p.get(name)
	}
	if c.p.has("body") {
		if values["body"], err = c.text("body"); err != nil {
			return err
		}
	}
	switch {
	case c.p.has("color"):
		values["color"] = c.p.get("color")
	case c.p.has("no-color"):
		values["color"] = nil
	}
	switch {
	case c.p.has("icon"):
		values["icon"] = c.p.get("icon")
	case c.p.has("no-icon"):
		values["icon"] = nil
	}
	switch {
	case c.p.has("avatar"):
		if values["avatar"], err = readAvatar(c.p.get("avatar")); err != nil {
			return err
		}
	case c.p.has("no-avatar"):
		values["avatar"] = nil
	}
	switch {
	case c.p.has("date"):
		day, relative, err := parseDate("date", c.p.get("date"))
		if err != nil {
			return err
		}
		values["date"] = day
		if relative {
			p.derived = append(p.derived, "values.date")
		}
	case c.p.has("no-date"):
		values["date"] = nil
	}
	switch {
	case c.p.has("assignee"):
		person, err := st.resolveIn(c.p.get("assignee"), "--assignee", "person")
		if err != nil {
			return err
		}
		values["assignee_id"] = person.id
	case c.p.has("unassign"):
		values["assignee_id"] = nil
	}
	if c.p.has("status") {
		values["status"] = c.p.get("status")
	}
	return c.write([]*planned{p})
}

// runStatus serves `done` and `reopen`.
func runStatus(status string) func(c *call) error {
	return func(c *call) error {
		if err := c.argCount(1, -1); err != nil {
			return err
		}
		st, err := c.state()
		if err != nil {
			return err
		}
		var plans []*planned
		for _, arg := range c.args {
			t, err := st.resolveIn(arg, "", "task")
			if err != nil {
				return err
			}
			plans = append(plans, &planned{cmd: patchCmd(t, map[string]any{"status": status}), subject: t.row})
		}
		return c.write(plans)
	}
}

// runDelete serves `rm` (op delete) and `restore`; rm of a conflict dismisses it.
func runDelete(op string) func(c *call) error {
	return func(c *call) error {
		if err := c.argCount(1, -1); err != nil {
			return err
		}
		st, err := c.state()
		if err != nil {
			return err
		}
		var plans []*planned
		for _, arg := range c.args {
			t, err := st.resolve(arg)
			if err != nil {
				return err
			}
			plans = append(plans, &planned{cmd: map[string]any{"op": op, "table": t.table, "id": t.id}, subject: t.row})
		}
		return c.write(plans)
	}
}

func runMv(c *call) error {
	if err := c.argCount(1, 1); err != nil {
		return err
	}
	where, err := c.p.exclusive("area", "inbox", "parent", "top")
	if err != nil {
		return err
	}
	order, err := c.p.exclusive("before", "after", "first", "last", "up", "down")
	if err != nil {
		return err
	}
	shift, err := c.p.exclusive("indent", "outdent")
	if err != nil {
		return err
	}
	switch {
	case shift != "" && (where != "" || order != ""):
		return usageErr("--%s cannot be combined with placement or order flags", shift)
	case where == "" && order == "" && shift == "":
		return usageErr("mv needs a placement (--area, --inbox, --parent, --top), an order (--before, --after, " +
			"--first, --last, --up, --down), or --indent/--outdent")
	case (order == "up" || order == "down") && where != "":
		return usageErr("--%s reorders within the current placement; it cannot be combined with --%s", order, where)
	}
	st, err := c.state()
	if err != nil {
		return err
	}
	t, err := st.resolve(c.args[0])
	if err != nil {
		return err
	}
	switch t.table {
	case "areas":
		if where == "area" || where == "inbox" || shift != "" {
			return usageErr("--%s is for tasks; an area nests with --parent or --top and reorders with --before, "+
				"--after, --first, --last, --up, or --down", cmp.Or(where, shift))
		}
		return c.mvArea(st, t, where, order)
	case "views":
		if where != "" || shift != "" {
			return usageErr("a view has no placement; reorder it with --before, --after, --first, --last, --up, or --down")
		}
		return c.mvFlat(st, t, order)
	case "items":
		if where == "top" {
			return usageErr("--top moves an area to the top level; a task goes to an area (--area), the Inbox (--inbox), or under a task (--parent)")
		}
	default:
		return usageErr("a %s cannot be moved", singular(t.table))
	}
	switch shift {
	case "indent":
		return c.mvIndent(st, t)
	case "outdent":
		return c.mvOutdent(st, t)
	}

	cmd := map[string]any{"op": "move", "table": "items", "id": t.id}
	p := &planned{cmd: cmd, subject: t.row}
	var at placement
	switch where {
	case "area":
		area, err := st.resolveIn(c.p.get("area"), "--area", "area")
		if err != nil {
			return err
		}
		at.area = area.id
	case "parent":
		parent, err := st.resolveIn(c.p.get("parent"), "--parent", "task")
		if err != nil {
			return err
		}
		at.parent = parent.id
	}
	if where != "" {
		cmd["parent_id"], cmd["area_id"] = at.values()
	} else {
		p.derived = append(p.derived, "parent_id", "area_id")
	}
	var sib target
	if order == "before" || order == "after" {
		if sib, err = st.resolveIn(c.p.get(order), "--"+order, "task"); err != nil {
			return err
		}
		if sib.id == t.id {
			return usageErr("--%s names the item being moved", order)
		}
	}
	if order != "" {
		p.derived = append(p.derived, "position")
		p.extends = true
	}
	p.fill = func(cmd map[string]any) ([]map[string]any, error) {
		from := placementOf(t.row)
		to := at
		switch {
		case where == "" && sib.id != "":
			to = placementOf(sib.row)
		case where == "":
			to = from
		case sib.id != "" && placementOf(sib.row) != to:
			return nil, usageErr("--%s %s is not in the placement --%s names", order, sib.id, where)
		}
		cmd["parent_id"], cmd["area_id"] = to.values()
		if order == "" {
			if to == from {
				return nil, errNoChange
			}
			return nil, nil // the server appends at the end of the new placement
		}
		others := keysOf(st.liveSiblings(to, t.id))
		index, err := orderIndex(others, t.row, sib.id, order)
		if err != nil {
			return nil, err
		}
		if to == from && !deleted(t.row) && index == indexAmong(others, t.row) {
			return nil, errNoChange
		}
		position, respace := keyAt(others, index)
		cmd["position"] = position
		return itemMoves(to, respace), nil
	}
	return c.write([]*planned{p})
}

// indexAmong counts the rows of others that sort at or before r: the index r takes among them
// when it is not one of them.
func indexAmong(others []keyed, r row) int {
	k := keyed{str(r, "id"), str(r, "position")}
	return len(slices.DeleteFunc(slices.Clone(others), func(o keyed) bool {
		return o.position > k.position || (o.position == k.position && o.id > k.id)
	}))
}

// orderIndex is the target index among others for an order flag; errNoChange when the row is
// already at the edge it would cross.
func orderIndex(others []keyed, r row, sibID, order string) (int, error) {
	from := indexAmong(others, r)
	switch order {
	case "first":
		return 0, nil
	case "last":
		return len(others), nil
	case "up":
		if from == 0 {
			return 0, errNoChange
		}
		return from - 1, nil
	case "down":
		if from >= len(others) {
			return 0, errNoChange
		}
		return from + 1, nil
	}
	at := slices.IndexFunc(others, func(k keyed) bool { return k.id == sibID })
	if at < 0 {
		return 0, usageErr("--%s %s is in Trash", order, sibID)
	}
	if order == "after" {
		at++
	}
	return at, nil
}

// nestErr reports why an area cannot be nested under the area parent: it is itself, a sub-area (areas
// nest two levels deep), or in Trash; or, when area is the id of an existing area, because that area
// has live sub-areas of its own. area "" is a new area. These are the cases the server would turn
// into area_too_deep, a no-op move, or a top-level create; the CLI fails before sending.
func (s *state) nestErr(area string, parent row) error {
	id := str(parent, "id")
	switch {
	case id == area:
		return usageErr("an area cannot be nested in itself")
	case str(parent, "parent_id") != "":
		return usageErr("areas nest two levels deep: %s is a sub-area, so nothing can nest under it", id)
	case area != "" && len(s.liveAreas(area, "")) > 0:
		return usageErr("areas nest two levels deep: %s has sub-areas, so it cannot become one", area)
	case s.areaInTrash(parent):
		return usageErr("area %s is in Trash; restore it or pick another parent", id)
	}
	return nil
}

// mvArea nests, un-nests, and reorders an area. Siblings are the areas with the same parent: a
// placement flag (--parent, --top) names the new parent, order flags position the area among its
// siblings there, and --before/--after alone use that sibling's parent. Depth is checked against
// current state before anything is sent (nestErr). The command always carries the new position
// (contract §3); re-spacing moves stay in the destination's sibling group.
func (c *call) mvArea(st *state, t target, where, order string) error {
	var parent, sib target
	var err error
	if where == "parent" {
		if parent, err = st.resolveIn(c.p.get("parent"), "--parent", "area"); err != nil {
			return err
		}
	}
	if order == "before" || order == "after" {
		if sib, err = st.resolveIn(c.p.get(order), "--"+order, "area"); err != nil {
			return err
		}
		if sib.id == t.id {
			return usageErr("--%s names the area being moved", order)
		}
	}
	cmd := map[string]any{"op": "move", "table": "areas", "id": t.id}
	p := &planned{cmd: cmd, subject: t.row, derived: []string{"position"}, extends: true}
	switch {
	case where == "parent":
		cmd["parent_id"] = parent.id
	case where == "top":
		cmd["parent_id"] = nil
	case sib.id != "":
		p.derived = append(p.derived, "parent_id")
	}
	p.fill = func(cmd map[string]any) ([]map[string]any, error) {
		from := str(t.row, "parent_id")
		to := from
		switch {
		case where == "parent":
			to = parent.id
		case where == "top":
			to = ""
		case sib.id != "":
			to = str(sib.row, "parent_id")
		}
		if sib.id != "" && where != "" && str(sib.row, "parent_id") != to {
			return nil, usageErr("--%s %s is not under the parent --%s names", order, sib.id, where)
		}
		if to != from && to != "" {
			if err := st.nestErr(t.id, st.rows["areas"][to]); err != nil {
				return nil, err
			}
		}
		if sib.id != "" && where == "" {
			cmd["parent_id"] = nullable(to)
		}
		others := keysOf(st.liveAreas(to, t.id))
		index := len(others) // a placement flag alone appends
		if order != "" {
			if index, err = orderIndex(others, t.row, sib.id, order); err != nil {
				return nil, err
			}
		}
		if to == from && (order == "" || (!deleted(t.row) && index == indexAmong(others, t.row))) {
			return nil, errNoChange
		}
		position, respace := keyAt(others, index)
		cmd["position"] = position
		return flatMoves("areas", respace), nil
	}
	return c.write([]*planned{p})
}

// mvFlat reorders a view.
func (c *call) mvFlat(st *state, t target, order string) error {
	var sib target
	if order == "before" || order == "after" {
		var err error
		if sib, err = st.resolveIn(c.p.get(order), "--"+order, singular(t.table)); err != nil {
			return err
		}
		if sib.id == t.id {
			return usageErr("--%s names the row being moved", order)
		}
	}
	cmd := map[string]any{"op": "move", "table": t.table, "id": t.id}
	p := &planned{cmd: cmd, subject: t.row, derived: []string{"position"}, extends: true}
	p.fill = func(cmd map[string]any) ([]map[string]any, error) {
		others := keysOf(st.liveFlat(t.table, t.id))
		index, err := orderIndex(others, t.row, sib.id, order)
		if err != nil {
			return nil, err
		}
		if !deleted(t.row) && index == indexAmong(others, t.row) {
			return nil, errNoChange
		}
		position, respace := keyAt(others, index)
		cmd["position"] = position
		return flatMoves(t.table, respace), nil
	}
	return c.write([]*planned{p})
}

// mvIndent moves a task under its previous sibling, last among that sibling's children (the server
// appends when the move carries no position).
func (c *call) mvIndent(st *state, t target) error {
	cmd := map[string]any{"op": "move", "table": "items", "id": t.id}
	p := &planned{cmd: cmd, subject: t.row, derived: []string{"parent_id", "area_id"}}
	p.fill = func(cmd map[string]any) ([]map[string]any, error) {
		others := st.liveSiblings(placementOf(t.row), t.id)
		from := indexAmong(keysOf(others), t.row)
		if from == 0 {
			return nil, usageErr("%s has no previous sibling to indent under", t.id)
		}
		cmd["parent_id"], cmd["area_id"] = str(others[from-1], "id"), nil
		return nil, nil
	}
	return c.write([]*planned{p})
}

// mvOutdent moves a task into its parent's placement, right after the parent.
func (c *call) mvOutdent(st *state, t target) error {
	cmd := map[string]any{"op": "move", "table": "items", "id": t.id}
	p := &planned{cmd: cmd, subject: t.row, derived: []string{"parent_id", "area_id", "position"}, extends: true}
	p.fill = func(cmd map[string]any) ([]map[string]any, error) {
		parent, ok := st.rows["items"][str(t.row, "parent_id")]
		if !ok {
			return nil, usageErr("%s is a root; there is nothing to outdent from", t.id)
		}
		to := placementOf(parent)
		others := keysOf(st.liveSiblings(to, t.id))
		// indexAmong counts the parent itself when it is live: the slot right after it.
		position, respace := keyAt(others, indexAmong(others, parent))
		cmd["parent_id"], cmd["area_id"] = to.values()
		cmd["position"] = position
		return itemMoves(to, respace), nil
	}
	return c.write([]*planned{p})
}
