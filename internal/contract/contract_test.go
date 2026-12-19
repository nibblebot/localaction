package contract

import (
	"slices"
	"testing"
)

func ids(rules []ConflictRule) []string {
	out := make([]string, len(rules))
	for i, r := range rules {
		out[i] = r.ID
	}
	return out
}

// The Go constants are what the server writes; contract.json is what the client and CLI read.
// They must name the same rules and codes in the same order.
func TestConstantsMatchContractJSON(t *testing.T) {
	c := Get()
	rules := []string{
		RulePlacementTrashed, RulePlacementMissing, RuleMoveTargetTrashed, RuleMoveTargetMissing,
		RuleMoveCycle, RuleAreaTooDeep, RuleAssigneeUnavail, RuleEditInTrash, RuleRestoreToInbox,
		RuleRestoreToTop, RuleMissingRow,
		RuleRowExists, RuleUnknownTable, RuleUnknownColumn,
	}
	if got := ids(c.ConflictRules); !slices.Equal(got, rules) {
		t.Errorf("conflict rules: contract.json %v, Go %v", got, rules)
	}
	rejects := []string{
		RejectBadCommand, RejectBadID, RejectUnknownOp, RejectUnknownTable, RejectUnknownColumn,
		RejectMissingValue, RejectBadValue, RejectReadonlyColumn, RejectInvalidPlacement,
		RejectSeqReused,
	}
	if !slices.Equal(c.ErrorCodes.Reject, rejects) {
		t.Errorf("reject codes: contract.json %v, Go %v", c.ErrorCodes.Reject, rejects)
	}
	httpCodes := []string{
		ErrUnauthorized, ErrBadRequest, ErrNotFound, ErrTooLarge, ErrQuery, ErrReadOnly, ErrInternal,
	}
	if !slices.Equal(c.ErrorCodes.HTTP, httpCodes) {
		t.Errorf("http codes: contract.json %v, Go %v", c.ErrorCodes.HTTP, httpCodes)
	}
}

func TestActionsReferenceKnownRulesOpsAndTables(t *testing.T) {
	c := Get()
	ops := []string{"put", "patch", "move", "delete", "restore"}
	rules := ids(c.ConflictRules)
	seen := map[string]bool{}
	for _, a := range c.Actions {
		if seen[a.ID] {
			t.Errorf("action %s listed twice", a.ID)
		}
		seen[a.ID] = true
		for _, r := range a.ConflictRules {
			if !slices.Contains(rules, r) {
				t.Errorf("action %s: unknown conflict rule %q", a.ID, r)
			}
		}
		if a.Command == nil {
			continue
		}
		if !slices.Contains(ops, a.Command.Op) {
			t.Errorf("action %s: unknown op %q", a.ID, a.Command.Op)
		}
		if a.Command.Table != "" && !slices.Contains(c.Tables, a.Command.Table) {
			t.Errorf("action %s: unknown table %q", a.ID, a.Command.Table)
		}
	}
}

func TestEnumsCoverPaletteAndSeedValues(t *testing.T) {
	var palette []string
	for _, col := range Get().Colors {
		palette = append(palette, col.ID)
	}
	if !slices.Equal(Enum("color"), palette) {
		t.Errorf("color enum %v differs from palette %v", Enum("color"), palette)
	}
	var icons []string
	for _, icon := range Get().Icons {
		icons = append(icons, icon.ID)
	}
	if !slices.Equal(Enum("icon"), icons) {
		t.Errorf("icon enum %v differs from icon set %v", Enum("icon"), icons)
	}
	for _, name := range []string{"status", "color", "icon", "scope", "group_by", "sort"} {
		if len(Enum(name)) == 0 {
			t.Errorf("enum %s is empty", name)
		}
	}
	if !InEnum("status", "backlog") || InEnum("status", "archived") {
		t.Error("InEnum does not reflect the status enum")
	}
}
