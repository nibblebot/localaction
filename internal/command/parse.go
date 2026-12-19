package command

import (
	"bytes"
	"encoding/json"
	"fmt"
	"maps"
	"slices"
	"strconv"
	"unicode/utf8"

	"github.com/nibblebot/localaction/internal/contract"
	"github.com/nibblebot/localaction/internal/store"
)

// Push limits (contract §5).
const (
	MaxCommands  = 500
	MaxPushBytes = 4 << 20
)

// Reject is a hard reject: the command is malformed on its own (contract §3).
type Reject struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func (r *Reject) Error() string { return r.Code + ": " + r.Message }

func reject(code, format string, args ...any) *Reject {
	return &Reject{Code: code, Message: fmt.Sprintf(format, args...)}
}

// EnvelopeError fails a whole push request with 400 bad_request.
type EnvelopeError struct{ Message string }

func (e *EnvelopeError) Error() string { return e.Message }

func envelopeError(format string, args ...any) *EnvelopeError {
	return &EnvelopeError{Message: fmt.Sprintf(format, args...)}
}

// RawCommand is one command of a batch with its validated client_seq.
type RawCommand struct {
	ClientSeq int64
	Raw       json.RawMessage
}

// Batch is a parsed push envelope.
type Batch struct {
	ClientID      string
	SchemaVersion int
	Commands      []RawCommand
}

// ParseBatch validates a push envelope against a server at schema version current. Every error
// is an *EnvelopeError. The command count limit is the caller's to enforce (413, not 400).
func ParseBatch(body []byte, current int) (*Batch, error) {
	var env struct {
		ClientID      *string            `json:"client_id"`
		SchemaVersion json.RawMessage    `json:"schema_version"`
		Commands      *[]json.RawMessage `json:"commands"`
	}
	dec := json.NewDecoder(bytes.NewReader(body))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&env); err != nil {
		return nil, envelopeError("body must be {client_id, schema_version, commands}: %v", err)
	}
	if dec.More() {
		return nil, envelopeError("body must hold one JSON object")
	}
	if env.ClientID == nil {
		return nil, envelopeError("client_id is required")
	}
	if n := utf8.RuneCountInString(*env.ClientID); n < 1 || n > 200 {
		return nil, envelopeError("client_id must be 1-200 characters")
	}
	if env.SchemaVersion == nil {
		return nil, envelopeError("schema_version is required")
	}
	v, ok := positiveInt(env.SchemaVersion)
	if !ok {
		return nil, envelopeError("schema_version must be a positive integer")
	}
	if v > int64(current) {
		return nil, envelopeError("schema_version %d is newer than the server's %d", v, current)
	}
	version := int(v)
	if env.Commands == nil {
		return nil, envelopeError("commands must be an array")
	}
	b := &Batch{ClientID: *env.ClientID, SchemaVersion: version}
	seen := make(map[int64]bool, len(*env.Commands))
	for i, raw := range *env.Commands {
		fields, ok := jsonObject(raw)
		if !ok {
			return nil, envelopeError("commands[%d] must be an object", i)
		}
		seq, ok := positiveInt(fields["client_seq"])
		if !ok {
			return nil, envelopeError("commands[%d].client_seq must be a positive integer", i)
		}
		if seen[seq] {
			return nil, envelopeError("client_seq %d appears twice in the batch", seq)
		}
		seen[seq] = true
		b.Commands = append(b.Commands, RawCommand{ClientSeq: seq, Raw: raw})
	}
	return b, nil
}

// positiveInt decodes raw as a JSON number holding a positive integer that fits int64.
func positiveInt(raw json.RawMessage) (int64, bool) {
	if raw == nil {
		return 0, false
	}
	v, err := decodeValue(raw)
	n, ok := v.(json.Number)
	if err != nil || !ok {
		return 0, false
	}
	i, err := strconv.ParseInt(n.String(), 10, 64)
	return i, err == nil && i > 0
}

// Command is a validated command, its names translated to the current schema.
type Command struct {
	ClientSeq int64
	Op        string
	Table     string // current table name
	ID        string
	// Values holds put/patch values and move placement by current column name: string, nil, or
	// json.RawMessage for JSON columns.
	Values map[string]any
	// Sent is the values object as received (put/patch), the row_exists detail.
	Sent any
	// Dropped holds stale-client columns that no longer exist, keyed as received.
	Dropped map[string]any
	// DroppedTable is a stale-client table that no longer exists, as received.
	DroppedTable string
	// Canonical is the command as received minus client_seq, re-encoded with sorted keys: what
	// the log stores and what duplicate detection compares.
	Canonical json.RawMessage
}

// Catalog is the server schema a command is validated against.
type Catalog interface {
	Version() int
	Schema() *store.Schema
	Translate(from int, table string, columns []string) string
}

var commandKeys = []string{"client_seq", "op", "table", "id"}

// parse validates a command. It is a pure function of the command, the batch's schema version,
// and the server schema: a resent command always gets the same verdict.
func parse(rc RawCommand, batchVersion int, cat Catalog, specs map[string]*tableSpec) (*Command, *Reject) {
	fields, _ := jsonObject(rc.Raw) // ParseBatch checked the shape
	decoded, err := decodeValue(rc.Raw)
	if err != nil {
		return nil, reject(contract.RejectBadCommand, "command is not valid JSON")
	}
	canon := decoded.(map[string]any)
	delete(canon, "client_seq")
	cmd := &Command{ClientSeq: rc.ClientSeq, Canonical: encodeValue(canon), Values: map[string]any{}}

	op, ok := jsonString(fields["op"])
	if !ok {
		return nil, reject(contract.RejectBadCommand, "op must be a string")
	}
	if !slices.Contains(ops, op) {
		return nil, reject(contract.RejectUnknownOp, "unknown op %q", op)
	}
	cmd.Op = op
	if cmd.ID, ok = jsonString(fields["id"]); !ok || !ValidID(cmd.ID) {
		return nil, reject(contract.RejectBadID, "id must match [A-Za-z0-9_-]{1,64}")
	}
	table, ok := jsonString(fields["table"])
	if !ok {
		return nil, reject(contract.RejectBadCommand, "table must be a string")
	}

	// Column values: in values for put and patch, top-level keys for move.
	raws := map[string]json.RawMessage{}
	for _, key := range slices.Sorted(maps.Keys(fields)) {
		raw := fields[key]
		if slices.Contains(commandKeys, key) {
			continue
		}
		switch {
		case key == "values" && (op == OpPut || op == OpPatch):
			if raws, ok = jsonObject(raw); !ok {
				return nil, reject(contract.RejectBadCommand, "values must be an object")
			}
		case op == OpMove && key != "values":
			raws[key] = raw
		default:
			return nil, reject(contract.RejectBadCommand, "unexpected field %q for op %s", key, op)
		}
	}
	if _, ok := fields["values"]; !ok && (op == OpPut || op == OpPatch) {
		return nil, reject(contract.RejectBadCommand, "%s needs a values object", op)
	}
	if op == OpPut || op == OpPatch {
		cmd.Sent = canon["values"]
	}

	received := slices.Sorted(maps.Keys(raws))
	current := slices.Clone(received)
	stale := batchVersion < cat.Version()
	cmd.Table = table
	if stale {
		cmd.Table = cat.Translate(batchVersion, table, current)
	}
	t, spec := cat.Schema().Synced(cmd.Table), specs[cmd.Table]
	if t == nil || spec == nil {
		if stale {
			cmd.DroppedTable = table
			return cmd, nil
		}
		return nil, reject(contract.RejectUnknownTable, "unknown table %q", table)
	}
	if !spec.allows(op) {
		return nil, reject(contract.RejectBadCommand, "op %s is not allowed on %s", op, cmd.Table)
	}

	var known []int
	for i, col := range current {
		if t.Has(col) {
			known = append(known, i)
			continue
		}
		if !stale {
			return nil, reject(contract.RejectUnknownColumn, "unknown column %s.%s", cmd.Table, col)
		}
		if cmd.Dropped == nil {
			cmd.Dropped = map[string]any{}
		}
		v, _ := decodeValue(raws[received[i]])
		cmd.Dropped[received[i]] = v
	}
	for _, i := range known {
		if !spec.canWrite(op, current[i]) {
			return nil, reject(contract.RejectReadonlyColumn, "%s.%s is not writable by %s",
				cmd.Table, current[i], op)
		}
	}
	for _, i := range known {
		v, msg := spec.values[current[i]](raws[received[i]])
		if msg != "" {
			return nil, reject(contract.RejectBadValue, "%s.%s %s", cmd.Table, current[i], msg)
		}
		cmd.Values[current[i]] = v
	}
	if op == OpPatch && len(received) == 0 {
		return nil, reject(contract.RejectMissingValue, "patch needs at least one value")
	}
	for _, col := range spec.required[op] {
		if _, ok := cmd.Values[col]; !ok {
			return nil, reject(contract.RejectMissingValue, "%s on %s needs %s", op, cmd.Table, col)
		}
	}
	if cmd.Table == "items" && (op == OpPut || op == OpMove) {
		parent, area := cmd.Values["parent_id"], cmd.Values["area_id"]
		switch {
		case parent != nil && area != nil:
			return nil, reject(contract.RejectInvalidPlacement, "parent_id and area_id cannot both be set")
		case parent != nil && parent == cmd.ID:
			return nil, reject(contract.RejectInvalidPlacement, "an item cannot be its own parent")
		}
	}
	if cmd.Table == "areas" && cmd.Values["parent_id"] == cmd.ID {
		return nil, reject(contract.RejectInvalidPlacement, "an area cannot be its own parent")
	}
	return cmd, nil
}
