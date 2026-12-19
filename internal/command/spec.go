package command

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"time"

	"roci.dev/fracdex"

	"github.com/nibblebot/localaction/internal/contract"
)

// Ops (contract §3).
const (
	OpPut     = "put"
	OpPatch   = "patch"
	OpMove    = "move"
	OpDelete  = "delete"
	OpRestore = "restore"
)

var ops = []string{OpPut, OpPatch, OpMove, OpDelete, OpRestore}

// validator checks one column value and returns it in storable form: string, nil, or
// json.RawMessage for JSON columns. A non-empty message means bad_value.
type validator func(raw json.RawMessage) (any, string)

// tableSpec is the writable-columns table of contract §3 for one table. delete and restore are
// allowed on every synced table; put, patch, and move only where they list columns.
type tableSpec struct {
	writable map[string][]string // op -> writable columns
	required map[string][]string // op -> required columns
	values   map[string]validator
}

func (t *tableSpec) allows(op string) bool {
	return op == OpDelete || op == OpRestore || len(t.writable[op]) > 0
}

func (t *tableSpec) canWrite(op, column string) bool {
	for _, c := range t.writable[op] {
		if c == column {
			return true
		}
	}
	return false
}

// shippedSpecs describes the current schema (the newest migration).
var shippedSpecs = map[string]*tableSpec{
	"areas": {
		writable: map[string][]string{
			OpPut:   {"name", "body", "color", "icon", "parent_id", "position"},
			OpPatch: {"name", "body", "color", "icon"},
			OpMove:  {"parent_id", "position"},
		},
		required: map[string][]string{OpPut: {"name"}, OpMove: {"position"}},
		values: map[string]validator{
			"name": text, "body": text, "color": nullableEnum("color"), "icon": nullableEnum("icon"),
			"parent_id": ref,
			"position":  position,
		},
	},
	"items": {
		writable: map[string][]string{
			OpPut: {"title", "body", "status", "date", "assignee_id", "parent_id", "area_id",
				"position"},
			OpPatch: {"title", "body", "status", "date", "assignee_id"},
			OpMove:  {"parent_id", "area_id", "position"},
		},
		required: map[string][]string{OpPut: {"title"}, OpMove: {"parent_id", "area_id"}},
		values: map[string]validator{
			"title": text, "body": text, "status": enum("status"), "date": date, "assignee_id": ref,
			"parent_id": ref, "area_id": ref, "position": position,
		},
	},
	"people": {
		writable: map[string][]string{OpPut: {"name", "avatar"}, OpPatch: {"name", "avatar"}},
		required: map[string][]string{OpPut: {"name"}},
		values:   map[string]validator{"name": text, "avatar": avatar},
	},
	"views": {
		writable: map[string][]string{
			OpPut:   {"name", "scope", "filter", "group_by", "sort", "position"},
			OpPatch: {"name", "scope", "filter", "group_by", "sort"},
			OpMove:  {"position"},
		},
		required: map[string][]string{OpPut: {"name", "scope"}, OpMove: {"position"}},
		values: map[string]validator{
			"name": text, "scope": scope, "filter": filter, "group_by": enum("group_by"),
			"sort": sortKey, "position": position,
		},
	},
	"conflicts": {},
}

var (
	idPattern   = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)
	dayPattern  = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)
	dateExprPat = regexp.MustCompile(`^(today([+-]\d{1,5})?|week_start|week_end)$`)
)

// ValidID reports whether s is a well-formed row id (contract §1).
func ValidID(s string) bool { return idPattern.MatchString(s) }

// ValidDay reports whether s is a real calendar day in YYYY-MM-DD form.
func ValidDay(s string) bool {
	if !dayPattern.MatchString(s) {
		return false
	}
	_, err := time.Parse(time.DateOnly, s)
	return err == nil
}

// ValidPosition reports whether key is a fractional-index key the Go library accepts as a bound.
func ValidPosition(key string) bool {
	if key == "" || len(key) > 256 {
		return false
	}
	_, err := fracdex.KeyBetween(key, "")
	return err == nil
}

func isNull(raw json.RawMessage) bool { return string(bytes.TrimSpace(raw)) == "null" }

// jsonString decodes raw as a JSON string; null and other types fail.
func jsonString(raw json.RawMessage) (string, bool) {
	var s string
	if raw == nil || isNull(raw) || json.Unmarshal(raw, &s) != nil {
		return "", false
	}
	return s, true
}

// jsonObject decodes raw as a JSON object; null and other types fail.
func jsonObject(raw json.RawMessage) (map[string]json.RawMessage, bool) {
	var m map[string]json.RawMessage
	if raw == nil || isNull(raw) || json.Unmarshal(raw, &m) != nil {
		return nil, false
	}
	return m, true
}

func text(raw json.RawMessage) (any, string) {
	if s, ok := jsonString(raw); ok {
		return s, ""
	}
	return nil, "must be a string"
}

func enum(name string) validator {
	return func(raw json.RawMessage) (any, string) {
		if s, ok := jsonString(raw); ok && contract.InEnum(name, s) {
			return s, ""
		}
		return nil, fmt.Sprintf("must be one of %s", strings.Join(contract.Enum(name), ", "))
	}
}

func nullableEnum(name string) validator {
	return func(raw json.RawMessage) (any, string) {
		if isNull(raw) {
			return nil, ""
		}
		v, msg := enum(name)(raw)
		if msg != "" {
			msg += " or null"
		}
		return v, msg
	}
}

func date(raw json.RawMessage) (any, string) {
	if isNull(raw) {
		return nil, ""
	}
	if s, ok := jsonString(raw); ok && ValidDay(s) {
		return s, ""
	}
	return nil, "must be a real day as YYYY-MM-DD, or null"
}

func ref(raw json.RawMessage) (any, string) {
	if isNull(raw) {
		return nil, ""
	}
	if s, ok := jsonString(raw); ok && ValidID(s) {
		return s, ""
	}
	return nil, "must be an id or null"
}

// ValidAvatar reports whether s is a photo as contract §3 allows it: a base64 data URL of one of
// the contract's media types, at most its maximum length.
func ValidAvatar(s string) bool {
	spec := contract.Avatar()
	if len(s) > spec.MaxLength {
		return false
	}
	rest, ok := strings.CutPrefix(s, "data:")
	if !ok {
		return false
	}
	media, data, ok := strings.Cut(rest, ";base64,")
	if !ok || !slices.Contains(spec.MediaTypes, media) || data == "" {
		return false
	}
	_, err := base64.StdEncoding.DecodeString(data)
	return err == nil
}

func avatar(raw json.RawMessage) (any, string) {
	if isNull(raw) {
		return nil, ""
	}
	if s, ok := jsonString(raw); ok && ValidAvatar(s) {
		return s, ""
	}
	spec := contract.Avatar()
	return nil, fmt.Sprintf("must be a base64 data URL (%s) of at most %d characters, or null",
		strings.Join(spec.MediaTypes, ", "), spec.MaxLength)
}

func position(raw json.RawMessage) (any, string) {
	if s, ok := jsonString(raw); ok && ValidPosition(s) {
		return s, ""
	}
	return nil, "must be a fractional-index key of at most 256 characters"
}

func sortKey(raw json.RawMessage) (any, string) {
	if s, ok := jsonString(raw); ok && contract.InEnum("sort", strings.TrimPrefix(s, "-")) {
		return s, ""
	}
	return nil, fmt.Sprintf("must be one of %s, optionally prefixed with -",
		strings.Join(contract.Enum("sort"), ", "))
}

// scope validates a view scope (contract §9) and returns it re-encoded with sorted keys.
func scope(raw json.RawMessage) (any, string) {
	m, ok := jsonObject(raw)
	if !ok {
		return nil, "must be an object"
	}
	typ, ok := jsonString(m["type"])
	if !ok || !contract.InEnum("scope", typ) {
		return nil, fmt.Sprintf("type must be one of %s", strings.Join(contract.Enum("scope"), ", "))
	}
	needsID := typ == "area" || typ == "item" || typ == "person"
	for k := range m {
		if k != "type" && !(k == "id" && needsID) {
			return nil, fmt.Sprintf("unexpected key %q for type %s", k, typ)
		}
	}
	if needsID {
		if id, ok := jsonString(m["id"]); !ok || !ValidID(id) {
			return nil, fmt.Sprintf("type %s needs an id", typ)
		}
	}
	return canonicalJSON(raw)
}

// filter validates a view filter (contract §9) and returns it re-encoded with sorted keys.
func filter(raw json.RawMessage) (any, string) {
	m, ok := jsonObject(raw)
	if !ok {
		return nil, "must be an object"
	}
	for k, v := range m {
		var msg string
		switch k {
		case "status":
			msg = enumArray(k, v)
		case "date":
			msg = dateFilter(v)
		case "assignee":
			msg = assigneeFilter(v)
		case "text":
			if _, ok := jsonString(v); !ok {
				msg = "must be a string"
			}
		default:
			msg = "is not a filter key"
		}
		if msg != "" {
			return nil, fmt.Sprintf("%s %s", k, msg)
		}
	}
	return canonicalJSON(raw)
}

func enumArray(name string, raw json.RawMessage) string {
	var vals []json.RawMessage
	if isNull(raw) || json.Unmarshal(raw, &vals) != nil {
		return "must be an array"
	}
	for _, v := range vals {
		if s, ok := jsonString(v); !ok || !contract.InEnum(name, s) {
			return fmt.Sprintf("values must be among %s", strings.Join(contract.Enum(name), ", "))
		}
	}
	return ""
}

func validDateExpr(s string) bool { return ValidDay(s) || dateExprPat.MatchString(s) }

func dateFilter(raw json.RawMessage) string {
	if s, ok := jsonString(raw); ok {
		if s == "none" || s == "any" {
			return ""
		}
		return `must be "none", "any", or {"from", "to"}`
	}
	m, ok := jsonObject(raw)
	if !ok {
		return `must be "none", "any", or {"from", "to"}`
	}
	for k, v := range m {
		if k != "from" && k != "to" {
			return fmt.Sprintf("has unexpected key %q", k)
		}
		if s, ok := jsonString(v); !ok || !validDateExpr(s) {
			return fmt.Sprintf("%s must be YYYY-MM-DD, today, today+N, today-N, week_start, or week_end", k)
		}
	}
	return ""
}

func assigneeFilter(raw json.RawMessage) string {
	if s, ok := jsonString(raw); ok {
		if s == "none" || s == "any" {
			return ""
		}
		return `must be "none", "any", or an array of ids`
	}
	var ids []json.RawMessage
	if isNull(raw) || json.Unmarshal(raw, &ids) != nil {
		return `must be "none", "any", or an array of ids`
	}
	for _, v := range ids {
		if s, ok := jsonString(v); !ok || !ValidID(s) {
			return "array must hold ids"
		}
	}
	return ""
}

// canonicalJSON re-encodes a JSON value with object keys sorted, numbers kept as written, and no
// HTML escaping.
func canonicalJSON(raw json.RawMessage) (json.RawMessage, string) {
	v, err := decodeValue(raw)
	if err != nil {
		return nil, "is not valid JSON"
	}
	return encodeValue(v), ""
}

func decodeValue(raw json.RawMessage) (any, error) {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	var v any
	if err := dec.Decode(&v); err != nil {
		return nil, err
	}
	return v, nil
}

func encodeValue(v any) json.RawMessage {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		panic(fmt.Sprintf("encode decoded JSON: %v", err)) // values come from json.Decoder
	}
	return bytes.TrimRight(buf.Bytes(), "\n")
}
