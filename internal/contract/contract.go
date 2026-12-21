// Package contract gives typed access to internal/contract/contract.json, the machine-readable
// part of docs/contract.md shared with the web client and the CLI.
package contract

import (
	"bytes"
	_ "embed"
	"encoding/json"
	"fmt"
	"slices"
)

//go:embed contract.json
var raw []byte

// Conflict rule ids (contract §7), in the order contract.json lists them.
const (
	RulePlacementTrashed  = "placement_trashed"
	RulePlacementMissing  = "placement_missing"
	RuleMoveTargetTrashed = "move_target_trashed"
	RuleMoveTargetMissing = "move_target_missing"
	RuleMoveCycle         = "move_cycle"
	RuleAreaTooDeep       = "area_too_deep"
	RuleAssigneeUnavail   = "assignee_unavailable"
	RuleEditInTrash       = "edit_in_trash"
	RuleRestoreToInbox    = "restore_to_inbox"
	RuleRestoreToTop      = "restore_to_top_level"
	RuleMissingRow        = "missing_row"
	RuleRowExists         = "row_exists"
	RuleUnknownTable      = "unknown_table"
	RuleUnknownColumn     = "unknown_column"
)

// Reject codes for hard-rejected commands (contract §3, §5).
const (
	RejectBadCommand       = "bad_command"
	RejectBadID            = "bad_id"
	RejectUnknownOp        = "unknown_op"
	RejectUnknownTable     = "unknown_table"
	RejectUnknownColumn    = "unknown_column"
	RejectMissingValue     = "missing_value"
	RejectBadValue         = "bad_value"
	RejectReadonlyColumn   = "readonly_column"
	RejectInvalidPlacement = "invalid_placement"
	RejectSeqReused        = "seq_reused"
)

// HTTP error codes (contract §5).
const (
	ErrUnauthorized = "unauthorized"
	ErrBadRequest   = "bad_request"
	ErrNotFound     = "not_found"
	ErrTooLarge     = "too_large"
	ErrQuery        = "query_error"
	ErrReadOnly     = "read_only"
	ErrInternal     = "internal"
)

// Color is an area colour from the palette.
type Color struct {
	ID    string `json:"id"`
	Label string `json:"label"`
	Hex   string `json:"hex"`
}

// Icon is a Lucide area icon: a symbol of the web client's `/lucide.svg` sprite (`<id>`), drawn in
// the area's colour.
type Icon struct {
	ID    string `json:"id"`
	Label string `json:"label"`
}

// ConflictRule names one conflict resolution of contract §7.
type ConflictRule struct {
	ID      string `json:"id"`
	Summary string `json:"summary"`
}

// ActionCommand is the command an action produces: an op, optionally a table, the columns it
// sets, and fixed values.
type ActionCommand struct {
	Op      string         `json:"op"`
	Table   string         `json:"table,omitempty"`
	Columns []string       `json:"columns,omitempty"`
	Values  map[string]any `json:"values,omitempty"`
}

// Action is one entry of the action registry (contract §10).
type Action struct {
	ID            string         `json:"id"`
	Label         string         `json:"label"`
	AppliesTo     []string       `json:"applies_to"`
	Command       *ActionCommand `json:"command"`
	CLI           string         `json:"cli"`
	ConflictRules []string       `json:"conflict_rules"`
}

// ErrorCodes groups the reject codes, the HTTP error codes, and the CLI exit-code table.
type ErrorCodes struct {
	Reject []string            `json:"reject"`
	HTTP   []string            `json:"http"`
	CLI    map[string][]string `json:"cli"`
}

// AvatarSpec bounds a person's photo (contract §3): a base64 data URL of one of MediaTypes, at
// most MaxLength characters, which clients produce as a Size×Size square.
type AvatarSpec struct {
	Size       int      `json:"size"`
	MaxLength  int      `json:"max_length"`
	MediaTypes []string `json:"media_types"`
}

// Contract is the decoded contract.json.
type Contract struct {
	SchemaVersion int                 `json:"schema_version"`
	Tables        []string            `json:"tables"`
	Enums         map[string][]string `json:"enums"`
	Avatar        AvatarSpec          `json:"avatar"`
	Colors        []Color             `json:"colors"`
	Icons         []Icon              `json:"icons"`
	ConflictRules []ConflictRule      `json:"conflict_rules"`
	ErrorCodes    ErrorCodes          `json:"error_codes"`
	Actions       []Action            `json:"actions"`
}

var spec = mustParse(raw)

func mustParse(data []byte) Contract {
	var c Contract
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&c); err != nil {
		panic(fmt.Sprintf("contract.json: %v", err))
	}
	return c
}

// Get returns the decoded contract. Callers must treat it as read-only.
func Get() *Contract { return &spec }

// JSON returns contract.json as embedded.
func JSON() []byte { return raw }

// SchemaVersion is the schema version the contract describes (the newest migration).
func SchemaVersion() int { return spec.SchemaVersion }

// Tables lists the synced tables.
func Tables() []string { return spec.Tables }

// Enum returns the allowed values of the named enumeration (status, color, icon, scope, group_by,
// sort), or nil for an unknown name.
func Enum(name string) []string { return spec.Enums[name] }

// Avatar returns the bounds of a person's photo.
func Avatar() AvatarSpec { return spec.Avatar }

// InEnum reports whether v is an allowed value of the named enumeration.
func InEnum(name, v string) bool { return slices.Contains(spec.Enums[name], v) }
