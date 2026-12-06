package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
)

// Command is a parsed, validated client command. Its JSON encoding is canonical (fixed field
// order, sorted value keys) and is what the change log stores and duplicate checks compare.
type Command struct {
	ClientSeq int64          `json:"client_seq"`
	Op        string         `json:"op"`
	Table     string         `json:"table"`
	ID        string         `json:"id"`
	Values    map[string]any `json:"values,omitempty"`
	ParentID  *string        `json:"parent_id,omitempty"`
	Position  *string        `json:"position,omitempty"`
}

// intent is what a no-op command wanted, recorded as a conflict's original values.
func (c Command) intent() map[string]any {
	out := map[string]any{"op": c.Op}
	for k, v := range c.Values {
		out[k] = v
	}
	if c.Op == "move" {
		out["parent_id"] = c.ParentID
	}
	if c.Position != nil {
		out["position"] = *c.Position
	}
	return out
}

var (
	commandFields = []string{"client_seq", "op", "table", "id", "values", "parent_id", "position"}
	serverOwned   = []string{"id", "created_at", "updated_at", "deleted_at"}
	// Columns a client may set, per op. Move carries parent_id/position at the top level.
	writableColumns = map[string][]string{
		"put":   {"title", "position", "status", "parent_id"},
		"patch": {"title", "position", "status"},
	}
	statuses = []string{"open", "backlog", "done"}
)

// parseCommand validates a command without reading state, so a hard reject is a pure function of
// the command: retrying a rejected command can never apply it later. The returned Command carries
// ClientSeq whenever it parsed, even on error.
func parseCommand(raw json.RawMessage) (Command, error) {
	var cmd Command
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil || fields == nil {
		return cmd, errors.New("command must be a JSON object")
	}
	if err := decodeField(fields, "client_seq", &cmd.ClientSeq); err != nil || cmd.ClientSeq < 1 {
		cmd.ClientSeq = 0
		return cmd, errors.New("client_seq must be a positive integer")
	}
	for _, key := range slices.Sorted(maps.Keys(fields)) {
		if !slices.Contains(commandFields, key) {
			return cmd, fmt.Errorf("unknown field %q", key)
		}
	}
	if err := decodeField(fields, "op", &cmd.Op); err != nil {
		return cmd, errors.New("op must be a string")
	}
	if err := decodeField(fields, "table", &cmd.Table); err != nil {
		return cmd, errors.New("table must be a string")
	}
	if err := decodeField(fields, "id", &cmd.ID); err != nil || cmd.ID == "" || len(cmd.ID) > 128 {
		return cmd, errors.New("id must be a non-empty string of at most 128 bytes")
	}
	switch cmd.Table {
	case "items":
	case "conflicts":
		return cmd, errors.New("table conflicts is server-owned")
	default:
		return cmd, fmt.Errorf("unknown table %q", cmd.Table)
	}

	_, hasValues := fields["values"]
	_, hasParent := fields["parent_id"]
	_, hasPosition := fields["position"]
	switch cmd.Op {
	case "put", "patch":
		if !hasValues || hasParent || hasPosition {
			return cmd, fmt.Errorf("%s takes values only", cmd.Op)
		}
		values, err := parseValues(fields["values"], writableColumns[cmd.Op])
		if err != nil {
			return cmd, err
		}
		if cmd.Op == "patch" && len(values) == 0 {
			return cmd, errors.New("patch needs at least one value")
		}
		cmd.Values = values
	case "move":
		if hasValues || !hasParent {
			return cmd, errors.New("move takes parent_id (string or null) and optional position")
		}
		parent, err := stringOrNull(fields["parent_id"])
		if err != nil || (parent != nil && *parent == "") {
			return cmd, errors.New("parent_id must be a non-empty string or null")
		}
		cmd.ParentID = parent
		if hasPosition {
			var pos string
			if err := json.Unmarshal(fields["position"], &pos); err != nil {
				return cmd, errors.New("position must be a string")
			}
			cmd.Position = &pos
		}
	case "delete":
		if hasValues || hasParent || hasPosition {
			return cmd, errors.New("delete takes no values")
		}
	default:
		return cmd, fmt.Errorf("unknown op %q", cmd.Op)
	}
	return cmd, nil
}

func decodeField(fields map[string]json.RawMessage, key string, dst any) error {
	raw, ok := fields[key]
	if !ok {
		return fmt.Errorf("missing %s", key)
	}
	return json.Unmarshal(raw, dst)
}

func parseValues(raw json.RawMessage, allowed []string) (map[string]any, error) {
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil || fields == nil {
		return nil, errors.New("values must be an object")
	}
	values := make(map[string]any, len(fields))
	for _, col := range slices.Sorted(maps.Keys(fields)) {
		if slices.Contains(serverOwned, col) {
			return nil, fmt.Errorf("column %s is server-owned", col)
		}
		if !slices.Contains(allowed, col) {
			return nil, fmt.Errorf("unknown or read-only column %q", col)
		}
		switch col {
		case "parent_id":
			parent, err := stringOrNull(fields[col])
			if err != nil || (parent != nil && *parent == "") {
				return nil, errors.New("parent_id must be a non-empty string or null")
			}
			if parent == nil {
				values[col] = nil
			} else {
				values[col] = *parent
			}
		default:
			var s string
			if err := json.Unmarshal(fields[col], &s); err != nil || isNull(fields[col]) {
				return nil, fmt.Errorf("%s must be a string", col)
			}
			if col == "status" && !slices.Contains(statuses, s) {
				return nil, fmt.Errorf("status must be one of %v", statuses)
			}
			values[col] = s
		}
	}
	return values, nil
}

func stringOrNull(raw json.RawMessage) (*string, error) {
	if isNull(raw) {
		return nil, nil
	}
	var s string
	if err := json.Unmarshal(raw, &s); err != nil {
		return nil, err
	}
	return &s, nil
}

func isNull(raw json.RawMessage) bool { return string(bytes.TrimSpace(raw)) == "null" }

func nullableString(v any) *string {
	if s, ok := v.(string); ok {
		return &s
	}
	return nil
}
