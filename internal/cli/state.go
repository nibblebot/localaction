package cli

import (
	"cmp"
	"encoding/json"
	"fmt"
	"slices"
	"strings"

	"github.com/nibblebot/localaction/internal/apiclient"
)

type row = apiclient.Row

// minPrefix is the shortest id prefix the CLI resolves (contract §12).
const minPrefix = 6

// syncedTables are the tables ids resolve in, in resolution and display order.
var syncedTables = []string{"areas", "items", "people", "views", "conflicts"}

// state is a snapshot indexed for the CLI: rows by table and id, items by placement.
type state struct {
	snap   *apiclient.Snapshot
	rows   map[string]map[string]row
	kids   map[string][]row // live and deleted children by parent id, in sibling order
	roots  map[string][]row // root items by area id ("" = Inbox), in sibling order
	areas  map[string][]row // live and deleted areas by parent area id ("" = top level), in sibling order
	shorts map[string]string
}

func newState(snap *apiclient.Snapshot) *state {
	s := &state{snap: snap, rows: map[string]map[string]row{}, kids: map[string][]row{}, roots: map[string][]row{},
		areas: map[string][]row{}}
	for _, t := range syncedTables {
		s.rows[t] = map[string]row{}
		for _, r := range snap.Tables[t] {
			s.rows[t][str(r, "id")] = r
		}
	}
	for _, a := range snap.Tables["areas"] {
		s.areas[str(a, "parent_id")] = append(s.areas[str(a, "parent_id")], a)
	}
	for _, it := range snap.Tables["items"] {
		if p := str(it, "parent_id"); p != "" {
			s.kids[p] = append(s.kids[p], it)
		} else {
			s.roots[str(it, "area_id")] = append(s.roots[str(it, "area_id")], it)
		}
	}
	for _, m := range []map[string][]row{s.kids, s.roots, s.areas} {
		for _, list := range m {
			slices.SortFunc(list, byPosition)
		}
	}
	return s
}

// str returns a text column, "" for null.
func str(r row, col string) string {
	s, _ := r[col].(string)
	return s
}

// num returns an integer column, 0 for null.
func num(r row, col string) int64 {
	n, _ := r[col].(json.Number)
	i, _ := n.Int64()
	return i
}

func deleted(r row) bool { return r["deleted_at"] != nil }

// byPosition is sibling order: (position, id) in byte order.
func byPosition(a, b row) int {
	return cmp.Or(strings.Compare(str(a, "position"), str(b, "position")), strings.Compare(str(a, "id"), str(b, "id")))
}

// target is a resolved row.
type target struct {
	table string
	id    string
	row   row
}

// resolve finds the row an id argument names in any synced table: an exact id, else a unique
// prefix of at least minPrefix characters.
func (s *state) resolve(arg string) (target, error) {
	var exact, prefix []target
	for _, t := range syncedTables {
		if r, ok := s.rows[t][arg]; ok {
			exact = append(exact, target{t, arg, r})
		}
	}
	if len(exact) == 0 && len(arg) >= minPrefix {
		for _, t := range syncedTables {
			for id, r := range s.rows[t] {
				if strings.HasPrefix(id, arg) {
					prefix = append(prefix, target{t, id, r})
				}
			}
		}
	}
	matches := exact
	if len(matches) == 0 {
		matches = prefix
	}
	switch len(matches) {
	case 1:
		return matches[0], nil
	case 0:
		if len(arg) < minPrefix {
			return target{}, notFoundErr("no row with id %q (id prefixes need at least %d characters)", arg, minPrefix)
		}
		return target{}, notFoundErr("no row with id %q", arg)
	}
	slices.SortFunc(matches, func(a, b target) int { return strings.Compare(a.id, b.id) })
	var names []string
	for _, m := range matches[:min(len(matches), 5)] {
		names = append(names, singular(m.table)+" "+m.id)
	}
	return target{}, &cliError{code: "ambiguous_id", exit: exitNotFound,
		message: fmt.Sprintf("id %q matches %d rows: %s", arg, len(matches), strings.Join(names, ", "))}
}

// resolveIn resolves arg and requires a row of type want (see singular).
func (s *state) resolveIn(arg, flag, want string) (target, error) {
	t, err := s.resolve(arg)
	if err != nil {
		return t, err
	}
	if got := singular(t.table); got != want {
		if flag != "" {
			return t, usageErr("%s needs a %s; %s is a %s", flag, want, t.id, got)
		}
		return t, usageErr("%s is a %s, not a %s", t.id, got, want)
	}
	return t, nil
}

// singular names a table's row type: area, task, person, view, conflict.
func singular(table string) string {
	switch table {
	case "items":
		return "task"
	case "people":
		return "person"
	}
	return strings.TrimSuffix(table, "s")
}

// label is a row's title or name.
func label(r row) string {
	if t, ok := r["title"].(string); ok {
		return t
	}
	return str(r, "name")
}

// placement is where an item sits: under parent, else a root in area ("" = Inbox).
type placement struct{ parent, area string }

func placementOf(item row) placement {
	if p := str(item, "parent_id"); p != "" {
		return placement{parent: p}
	}
	return placement{area: str(item, "area_id")}
}

func (p placement) values() (any, any) { return nullable(p.parent), nullable(p.area) }

func nullable(s string) any {
	if s == "" {
		return nil
	}
	return s
}

// siblings returns the items at p in sibling order, deleted ones included.
func (s *state) siblings(p placement) []row {
	if p.parent != "" {
		return s.kids[p.parent]
	}
	return s.roots[p.area]
}

// liveSiblings returns the non-deleted items at p, leaving out except.
func (s *state) liveSiblings(p placement, except string) []row {
	var out []row
	for _, r := range s.siblings(p) {
		if !deleted(r) && str(r, "id") != except {
			out = append(out, r)
		}
	}
	return out
}

// liveAreas returns the non-deleted areas under parent ("" = top level) in sibling order, leaving
// out except. A sub-area's siblings are the areas with the same parent.
func (s *state) liveAreas(parent, except string) []row {
	var out []row
	for _, r := range s.areas[parent] {
		if !deleted(r) && str(r, "id") != except {
			out = append(out, r)
		}
	}
	return out
}

// areaOutline lists every area, deleted ones included, in outline order: each top-level area by
// position followed by its sub-areas by position.
func (s *state) areaOutline() []row {
	var out []row
	for _, top := range s.areas[""] {
		out = append(out, top)
		out = append(out, s.areas[str(top, "id")]...)
	}
	return out
}

// areaTitle is an area's name, "Parent › Sub" for a sub-area.
func (s *state) areaTitle(a row) string {
	name := cmp.Or(str(a, "name"), "(unnamed area)")
	if parent, ok := s.rows["areas"][str(a, "parent_id")]; ok {
		return cmp.Or(str(parent, "name"), "(unnamed area)") + " › " + name
	}
	return name
}

// areaInTrash reports whether an area is in Trash: deleted itself or through its parent area
// (contract §2).
func (s *state) areaInTrash(a row) bool {
	if deleted(a) {
		return true
	}
	parent, ok := s.rows["areas"][str(a, "parent_id")]
	return ok && deleted(parent)
}

// liveFlat returns the non-deleted rows of a flat ordered table (views), leaving out except.
func (s *state) liveFlat(table, except string) []row {
	var out []row
	for _, r := range s.rows[table] {
		if !deleted(r) && str(r, "id") != except {
			out = append(out, r)
		}
	}
	slices.SortFunc(out, byPosition)
	return out
}

// ancestors returns an item's ancestors, nearest first.
func (s *state) ancestors(item row) []row {
	var out []row
	seen := map[string]bool{str(item, "id"): true}
	for p := str(item, "parent_id"); p != "" && !seen[p]; {
		parent, ok := s.rows["items"][p]
		if !ok {
			break
		}
		out = append(out, parent)
		seen[p] = true
		p = str(parent, "parent_id")
	}
	return out
}

// rootArea is the area an item belongs to through its root ("" = Inbox).
func (s *state) rootArea(item row) string {
	chain := s.ancestors(item)
	if len(chain) == 0 {
		return str(item, "area_id")
	}
	return str(chain[len(chain)-1], "area_id")
}

// inTrash reports whether a row is in Trash: deleted itself, for areas through the parent area,
// and for items through an ancestor or its root's area, which counts its parent area (contract §2).
func (s *state) inTrash(table string, r row) bool {
	switch {
	case table == "areas":
		return s.areaInTrash(r)
	case deleted(r):
		return true
	case table != "items":
		return false
	}
	for _, a := range s.ancestors(r) {
		if deleted(a) {
			return true
		}
	}
	area, ok := s.rows["areas"][s.rootArea(r)]
	return ok && s.areaInTrash(area)
}

// short is the display id: the shortest prefix of at least 8 characters that no other row
// shares, or the whole id.
func (s *state) short(id string) string {
	if s.shorts == nil {
		var ids []string
		for _, t := range syncedTables {
			for id := range s.rows[t] {
				ids = append(ids, id)
			}
		}
		slices.Sort(ids)
		s.shorts = make(map[string]string, len(ids))
		for i, id := range ids {
			n := min(8, len(id))
			for _, other := range []int{i - 1, i + 1} {
				if other >= 0 && other < len(ids) {
					n = max(n, commonPrefix(id, ids[other])+1)
				}
			}
			s.shorts[id] = id[:min(n, len(id))]
		}
	}
	if v, ok := s.shorts[id]; ok {
		return v
	}
	return id
}

func commonPrefix(a, b string) int {
	n := 0
	for n < len(a) && n < len(b) && a[n] == b[n] {
		n++
	}
	return n
}
