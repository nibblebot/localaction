package command

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"

	"roci.dev/fracdex"

	"github.com/nibblebot/localaction/internal/contract"
	"github.com/nibblebot/localaction/internal/store"
)

// maxDepth bounds ancestor walks; invariant 3 rules out cycles, so hitting it means corruption.
const maxDepth = 100_000

type conflict struct {
	rule   string
	detail any
}

// applier runs one accepted command inside its transaction: it resolves conflict rules (§7),
// writes the surviving changes, and collects after-images in write order.
type applier struct {
	ctx      context.Context
	tx       *sql.Tx
	cmd      *Command
	spec     *tableSpec
	clientID string
	seq      int64
	now      string

	rows      []store.RowChange
	conflicts []conflict
}

func (a *applier) conflict(rule string, detail any) {
	a.conflicts = append(a.conflicts, conflict{rule: rule, detail: detail})
}

func (a *applier) run() error {
	if a.cmd.DroppedTable != "" {
		a.conflict(contract.RuleUnknownTable, map[string]any{"table": a.cmd.DroppedTable})
		return a.writeConflicts()
	}
	row, err := store.ReadRow(a.ctx, a.tx, a.cmd.Table, a.cmd.ID)
	if err != nil {
		return err
	}
	switch {
	case a.cmd.Op == OpPut && row != nil:
		a.conflict(contract.RuleRowExists, a.cmd.Sent)
		return a.writeConflicts()
	case a.cmd.Op != OpPut && row == nil:
		a.conflict(contract.RuleMissingRow, map[string]any{})
		return a.writeConflicts()
	}
	if len(a.cmd.Dropped) > 0 {
		a.conflict(contract.RuleUnknownColumn, a.cmd.Dropped)
	}
	switch a.cmd.Op {
	case OpPut:
		err = a.put()
	case OpPatch:
		err = a.patch(row)
	case OpMove:
		err = a.move()
	case OpDelete:
		err = a.delete(row)
	case OpRestore:
		err = a.restore(row)
	}
	if err != nil {
		return err
	}
	return a.writeConflicts()
}

func (a *applier) put() error {
	vals := maps.Clone(a.cmd.Values)
	table := a.cmd.Table
	var siblings func() (string, []any)
	switch table {
	case "items":
		if err := a.resolvePutPlacement(vals); err != nil {
			return err
		}
		if err := a.resolveAssignee(vals); err != nil {
			return err
		}
		if vals["status"] == "done" {
			vals["completed_at"] = a.now
		}
		siblings = func() (string, []any) { return itemSiblings(vals["parent_id"], vals["area_id"]) }
	case "areas":
		if err := a.resolveAreaPutPlacement(vals); err != nil {
			return err
		}
		siblings = func() (string, []any) { return areaSiblings(vals["parent_id"]) }
	default:
		if a.spec.canWrite(OpPut, "position") {
			siblings = func() (string, []any) { return "1 = 1", nil }
		}
	}
	if _, ok := vals["position"]; !ok && siblings != nil {
		where, args := siblings()
		pos, err := a.appendPosition(table, where, args...)
		if err != nil {
			return err
		}
		vals["position"] = pos
	}
	vals["id"] = a.cmd.ID
	vals["created_at"] = a.now
	vals["updated_at"] = a.now
	cols := slices.Sorted(maps.Keys(vals))
	args := make([]any, len(cols))
	quoted := make([]string, len(cols))
	for i, c := range cols {
		quoted[i], args[i] = store.QuoteIdent(c), sqlValue(vals[c])
	}
	_, err := a.tx.ExecContext(a.ctx, fmt.Sprintf(`INSERT INTO %s (%s) VALUES (%s)`,
		store.QuoteIdent(table), strings.Join(quoted, ", "),
		strings.TrimSuffix(strings.Repeat("?, ", len(cols)), ", ")), args...)
	if err != nil {
		return err
	}
	return a.record(table, a.cmd.ID)
}

// resolvePutPlacement applies placement_missing / placement_trashed: a create under a parent or
// area that is missing or in Trash lands in the Inbox as a root.
func (a *applier) resolvePutPlacement(vals map[string]any) error {
	var key, target string
	var exists, trashed bool
	var err error
	switch {
	case vals["parent_id"] != nil:
		key, target = "parent_id", vals["parent_id"].(string)
		exists, trashed, err = a.itemTrash(target)
	case vals["area_id"] != nil:
		key, target = "area_id", vals["area_id"].(string)
		var st areaState
		st, err = a.areaState(target)
		exists, trashed = st.exists, st.trashed
	default:
		return nil
	}
	if err != nil || (exists && !trashed) {
		return err
	}
	rule := contract.RulePlacementTrashed
	if !exists {
		rule = contract.RulePlacementMissing
	}
	a.conflict(rule, map[string]any{key: target})
	vals["parent_id"], vals["area_id"] = nil, nil
	return nil
}

// resolveAreaPutPlacement applies placement_missing, placement_trashed, and area_too_deep (the
// first that hits): a new area under a parent that is missing, in Trash, or itself a sub-area is
// created at the top level.
func (a *applier) resolveAreaPutPlacement(vals map[string]any) error {
	parent, ok := vals["parent_id"].(string)
	if !ok {
		return nil
	}
	st, err := a.areaState(parent)
	if err != nil {
		return err
	}
	var rule string
	switch {
	case !st.exists:
		rule = contract.RulePlacementMissing
	case st.trashed:
		rule = contract.RulePlacementTrashed
	case st.parent != "":
		rule = contract.RuleAreaTooDeep
	default:
		return nil
	}
	a.conflict(rule, map[string]any{"parent_id": parent})
	vals["parent_id"] = nil
	return nil
}

// resolveAssignee applies assignee_unavailable: an assignee that is missing or in Trash is dropped.
func (a *applier) resolveAssignee(vals map[string]any) error {
	id, ok := vals["assignee_id"].(string)
	if !ok {
		return nil
	}
	exists, deleted, err := a.deletedState("people", id)
	if err != nil || (exists && !deleted) {
		return err
	}
	a.conflict(contract.RuleAssigneeUnavail, map[string]any{"assignee_id": id})
	if a.cmd.Op == OpPut {
		vals["assignee_id"] = nil
	} else {
		delete(vals, "assignee_id")
	}
	return nil
}

func (a *applier) patch(row store.Row) error {
	vals := maps.Clone(a.cmd.Values)
	if a.cmd.Table == "items" {
		if err := a.resolveAssignee(vals); err != nil {
			return err
		}
		if status, ok := vals["status"]; ok {
			switch {
			case status != "done":
				vals["completed_at"] = nil
			case row["status"] != "done":
				vals["completed_at"] = a.now
			}
		}
	}
	if len(vals) == 0 {
		return nil
	}
	return a.edit(vals)
}

func (a *applier) move() error {
	vals := maps.Clone(a.cmd.Values)
	if a.cmd.Table == "items" {
		rule, err := a.moveRule(vals["parent_id"], vals["area_id"])
		if err != nil {
			return err
		}
		if rule != "" {
			a.conflict(rule, maps.Clone(a.cmd.Values))
			return nil
		}
		if _, ok := vals["position"]; !ok {
			where, args := itemSiblings(vals["parent_id"], vals["area_id"])
			pos, err := a.appendPosition("items", where+" AND id <> ?", append(args, a.cmd.ID)...)
			if err != nil {
				return err
			}
			vals["position"] = pos
		}
	}
	if _, ok := vals["parent_id"]; ok && a.cmd.Table == "areas" {
		rule, err := a.areaMoveRule(vals["parent_id"])
		if err != nil {
			return err
		}
		if rule != "" {
			a.conflict(rule, maps.Clone(a.cmd.Values))
			return nil
		}
	}
	return a.edit(vals)
}

// areaMoveRule returns the rule that turns an area move under parent into a no-op, if any. The
// first that hits wins: move_target_missing, area_too_deep (the parent is a sub-area, or the area
// has sub-areas of its own), move_target_trashed. A move to the top level always applies.
func (a *applier) areaMoveRule(parent any) (string, error) {
	id, ok := parent.(string)
	if !ok {
		return "", nil
	}
	st, err := a.areaState(id)
	if err != nil || !st.exists {
		return contract.RuleMoveTargetMissing, err
	}
	if st.parent != "" {
		return contract.RuleAreaTooDeep, nil
	}
	nested, err := a.hasLiveSubAreas(a.cmd.ID)
	switch {
	case err != nil:
		return "", err
	case nested:
		return contract.RuleAreaTooDeep, nil
	case st.trashed:
		return contract.RuleMoveTargetTrashed, nil
	}
	return "", nil
}

// moveRule returns the placement rule that turns an item move into a no-op, if any. The first
// that hits wins: move_target_missing, move_cycle, move_target_trashed.
func (a *applier) moveRule(parent, area any) (string, error) {
	switch {
	case parent != nil:
		exists, trashed, err := a.itemTrash(parent.(string))
		if err != nil || !exists {
			return contract.RuleMoveTargetMissing, err
		}
		cycle, err := a.hasAncestorOrSelf(parent.(string), a.cmd.ID)
		switch {
		case err != nil:
			return "", err
		case cycle:
			return contract.RuleMoveCycle, nil
		case trashed:
			return contract.RuleMoveTargetTrashed, nil
		}
	case area != nil:
		st, err := a.areaState(area.(string))
		switch {
		case err != nil:
			return "", err
		case !st.exists:
			return contract.RuleMoveTargetMissing, nil
		case st.trashed:
			return contract.RuleMoveTargetTrashed, nil
		}
	}
	return "", nil
}

// edit writes a patch or move and applies edit_in_trash: the edit stands, and a row that is in
// Trash afterwards gets a conflict row so the edit is not silently invisible.
func (a *applier) edit(vals map[string]any) error {
	if err := a.update(vals); err != nil {
		return err
	}
	var trashed bool
	var err error
	switch a.cmd.Table {
	case "items":
		_, trashed, err = a.itemTrash(a.cmd.ID)
	case "areas":
		var st areaState
		st, err = a.areaState(a.cmd.ID)
		trashed = st.trashed
	default:
		_, trashed, err = a.deletedState(a.cmd.Table, a.cmd.ID)
	}
	if err != nil {
		return err
	}
	if trashed {
		a.conflict(contract.RuleEditInTrash, map[string]any{})
	}
	return nil
}

func (a *applier) delete(row store.Row) error {
	if row["deleted_at"] != nil {
		return nil
	}
	return a.update(map[string]any{"deleted_at": a.now})
}

func (a *applier) restore(row store.Row) error {
	if row["deleted_at"] == nil {
		return nil
	}
	vals := map[string]any{"deleted_at": nil}
	if parent, ok := row["parent_id"].(string); ok && a.cmd.Table == "areas" {
		st, err := a.areaState(parent)
		if err != nil {
			return err
		}
		if st.trashed || st.parent != "" {
			a.conflict(contract.RuleRestoreToTop, map[string]any{
				"parent_id": parent, "position": row["position"],
			})
			where, args := areaSiblings(nil)
			pos, err := a.appendPosition("areas", where+" AND id <> ?", append(args, a.cmd.ID)...)
			if err != nil {
				return err
			}
			vals["parent_id"], vals["position"] = nil, pos
		}
	}
	if a.cmd.Table == "items" {
		var trashed bool
		var err error
		if parent, ok := row["parent_id"].(string); ok {
			_, trashed, err = a.itemTrash(parent)
		} else if area, ok := row["area_id"].(string); ok {
			var st areaState
			st, err = a.areaState(area)
			trashed = st.trashed
		}
		if err != nil {
			return err
		}
		if trashed {
			a.conflict(contract.RuleRestoreToInbox, map[string]any{
				"parent_id": row["parent_id"], "area_id": row["area_id"], "position": row["position"],
			})
			where, args := itemSiblings(nil, nil)
			pos, err := a.appendPosition("items", where+" AND id <> ?", append(args, a.cmd.ID)...)
			if err != nil {
				return err
			}
			vals["parent_id"], vals["area_id"], vals["position"] = nil, nil, pos
		}
	}
	return a.update(vals)
}

// update sets vals and updated_at on the command's row and records its after-image.
func (a *applier) update(vals map[string]any) error {
	vals["updated_at"] = a.now
	cols := slices.Sorted(maps.Keys(vals))
	sets := make([]string, len(cols))
	args := make([]any, 0, len(cols)+1)
	for i, c := range cols {
		sets[i] = store.QuoteIdent(c) + " = ?"
		args = append(args, sqlValue(vals[c]))
	}
	_, err := a.tx.ExecContext(a.ctx, fmt.Sprintf(`UPDATE %s SET %s WHERE id = ?`,
		store.QuoteIdent(a.cmd.Table), strings.Join(sets, ", ")), append(args, a.cmd.ID)...)
	if err != nil {
		return err
	}
	return a.record(a.cmd.Table, a.cmd.ID)
}

func (a *applier) record(table, id string) error {
	row, err := store.ReadRow(a.ctx, a.tx, table, id)
	if err != nil {
		return err
	}
	if row == nil {
		return fmt.Errorf("%s %s vanished after write", table, id)
	}
	a.rows = append(a.rows, store.RowChange{Table: table, ID: id, Row: row})
	return nil
}

// writeConflicts inserts one conflicts row per resolution, after the rows the command wrote.
func (a *applier) writeConflicts() error {
	table := a.cmd.Table
	if a.cmd.DroppedTable != "" {
		table = a.cmd.DroppedTable
	}
	for n, c := range a.conflicts {
		id := fmt.Sprintf("c%d-%d", a.seq, n)
		detail, err := json.Marshal(c.detail)
		if err != nil {
			return err
		}
		_, err = a.tx.ExecContext(a.ctx, `INSERT INTO conflicts (id, seq, client_id, client_seq, op,
			row_table, row_id, rule, command, detail, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			id, a.seq, a.clientID, a.cmd.ClientSeq, a.cmd.Op, table, a.cmd.ID, c.rule,
			string(a.cmd.Canonical), string(detail), a.now, a.now)
		if err != nil {
			return err
		}
		if err := a.record("conflicts", id); err != nil {
			return err
		}
	}
	return nil
}

// itemSiblings returns the WHERE clause selecting the items placed at (parent, area).
func itemSiblings(parent, area any) (string, []any) {
	switch {
	case parent != nil:
		return "parent_id = ?", []any{parent}
	case area != nil:
		return "parent_id IS NULL AND area_id = ?", []any{area}
	default:
		return "parent_id IS NULL AND area_id IS NULL", nil
	}
}

// areaSiblings returns the WHERE clause selecting the areas under parent (nil = top level).
func areaSiblings(parent any) (string, []any) {
	if parent == nil {
		return "parent_id IS NULL", nil
	}
	return "parent_id = ?", []any{parent}
}

// appendPosition returns a key after the greatest position among the selected rows, deleted
// rows included.
func (a *applier) appendPosition(table, where string, args ...any) (string, error) {
	var last sql.NullString
	err := a.tx.QueryRowContext(a.ctx, fmt.Sprintf(`SELECT MAX(position) FROM %s WHERE %s`,
		store.QuoteIdent(table), where), args...).Scan(&last)
	if err != nil {
		return "", err
	}
	return fracdex.KeyBetween(last.String, "")
}

// deletedState reports whether the row exists and whether its own deleted_at is set.
func (a *applier) deletedState(table, id string) (exists, deleted bool, err error) {
	var deletedAt sql.NullString
	err = a.tx.QueryRowContext(a.ctx, fmt.Sprintf(`SELECT deleted_at FROM %s WHERE id = ?`,
		store.QuoteIdent(table)), id).Scan(&deletedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return false, false, nil
	}
	return err == nil, deletedAt.Valid, err
}

// areaState is what the placement rules need to know about an area.
type areaState struct {
	exists  bool
	trashed bool   // it or an ancestor area is deleted (contract §2 "Trash")
	parent  string // its parent_id; "" for a top-level area
}

// areaState reads the area's parent and whether it is in Trash.
func (a *applier) areaState(id string) (areaState, error) {
	var st areaState
	cur := id
	for range maxDepth {
		var parent, deletedAt sql.NullString
		err := a.tx.QueryRowContext(a.ctx, `SELECT parent_id, deleted_at FROM areas WHERE id = ?`, cur).
			Scan(&parent, &deletedAt)
		switch {
		case errors.Is(err, sql.ErrNoRows) && cur == id:
			return st, nil
		case err != nil:
			return st, err
		}
		if cur == id {
			st.exists, st.parent = true, parent.String
		}
		if deletedAt.Valid {
			st.trashed = true
			return st, nil
		}
		if !parent.Valid {
			return st, nil
		}
		cur = parent.String
	}
	return st, fmt.Errorf("parents of area %s nest deeper than %d", id, maxDepth)
}

// hasLiveSubAreas reports whether an area that is not deleted itself names id as its parent.
func (a *applier) hasLiveSubAreas(id string) (bool, error) {
	var n int
	err := a.tx.QueryRowContext(a.ctx,
		`SELECT EXISTS (SELECT 1 FROM areas WHERE parent_id = ? AND deleted_at IS NULL)`, id).Scan(&n)
	return n == 1, err
}

// itemTrash reports whether the item exists and whether it is in Trash: it, an ancestor, or its
// root's area is in Trash (contract §2).
func (a *applier) itemTrash(id string) (exists, trashed bool, err error) {
	cur := id
	for range maxDepth {
		var parent, area, deletedAt sql.NullString
		err := a.tx.QueryRowContext(a.ctx,
			`SELECT parent_id, area_id, deleted_at FROM items WHERE id = ?`, cur).
			Scan(&parent, &area, &deletedAt)
		switch {
		case errors.Is(err, sql.ErrNoRows) && cur == id:
			return false, false, nil
		case err != nil:
			return false, false, err
		case deletedAt.Valid:
			return true, true, nil
		case parent.Valid:
			cur = parent.String
		case area.Valid:
			st, err := a.areaState(area.String)
			return true, st.trashed, err
		default:
			return true, false, nil
		}
	}
	return false, false, fmt.Errorf("ancestors of item %s nest deeper than %d", id, maxDepth)
}

// hasAncestorOrSelf reports whether target is start or one of start's ancestors.
func (a *applier) hasAncestorOrSelf(start, target string) (bool, error) {
	cur := start
	for range maxDepth {
		if cur == target {
			return true, nil
		}
		var parent sql.NullString
		err := a.tx.QueryRowContext(a.ctx, `SELECT parent_id FROM items WHERE id = ?`, cur).Scan(&parent)
		if err != nil {
			return false, err
		}
		if !parent.Valid {
			return false, nil
		}
		cur = parent.String
	}
	return false, fmt.Errorf("ancestors of item %s nest deeper than %d", start, maxDepth)
}

// sqlValue converts a command value to an SQL argument; JSON columns are stored as text.
func sqlValue(v any) any {
	if raw, ok := v.(json.RawMessage); ok {
		return string(raw)
	}
	return v
}
