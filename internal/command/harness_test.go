package command

import (
	"context"
	"encoding/json"
	"io/fs"
	"path/filepath"
	"reflect"
	"strconv"
	"testing"
	"time"

	"github.com/nibblebot/localaction/internal/store"
)

type M = map[string]any

var t0 = time.Date(2026, 12, 6, 9, 30, 0, 0, time.UTC)

func stamp(t time.Time) string { return t.UTC().Format(TimeLayout) }

type harness struct {
	t         *testing.T
	ctx       context.Context
	s         *store.Store
	e         *Engine
	now       time.Time
	client    string
	next      int64
	published []store.Change
}

func newHarness(t *testing.T) *harness { return newHarnessWith(t, store.Migrations()) }

func newHarnessWith(t *testing.T, migrations fs.FS) *harness {
	t.Helper()
	ctx := context.Background()
	s, err := store.OpenMigrations(ctx, filepath.Join(t.TempDir(), "test.sqlite"), migrations)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Close() })
	h := &harness{t: t, ctx: ctx, s: s, now: t0, client: "client-a"}
	h.e = NewEngine(s, func() time.Time { return h.now }, func(c store.Change) {
		h.published = append(h.published, c)
	})
	return h
}

// tick advances the clock by a second and returns the new timestamp.
func (h *harness) tick() string {
	h.now = h.now.Add(time.Second)
	return stamp(h.now)
}

func (h *harness) stamp() string { return stamp(h.now) }

// batch assigns the next client_seq to commands without one and parses the envelope as the HTTP
// handler would.
func (h *harness) batch(version int, cmds ...M) *Batch {
	h.t.Helper()
	list := make([]M, len(cmds))
	for i, c := range cmds {
		cc := M{}
		for k, v := range c {
			cc[k] = v
		}
		if _, ok := cc["client_seq"]; !ok {
			h.next++
			cc["client_seq"] = h.next
		}
		list[i] = cc
	}
	body, err := json.Marshal(M{"client_id": h.client, "schema_version": version, "commands": list})
	if err != nil {
		h.t.Fatal(err)
	}
	b, err := ParseBatch(body, h.s.Version())
	if err != nil {
		h.t.Fatalf("envelope: %v", err)
	}
	return b
}

func (h *harness) pushV(version int, cmds ...M) []Result {
	h.t.Helper()
	res, err := h.e.Push(h.ctx, h.batch(version, cmds...))
	if err != nil {
		h.t.Fatalf("push: %v", err)
	}
	return res
}

func (h *harness) push(cmds ...M) []Result { return h.pushV(h.s.Version(), cmds...) }

// apply pushes one command and requires it to be applied as a new change.
func (h *harness) apply(cmd M) Result {
	h.t.Helper()
	res := h.push(cmd)[0]
	if res.Status != StatusApplied || res.Duplicate || res.Change == nil {
		h.t.Fatalf("%v: got %+v (error %+v), want applied", cmd, res, res.Error)
	}
	return res
}

// rejectCode pushes one command and requires a hard reject.
func (h *harness) rejectCode(cmd M) string {
	h.t.Helper()
	res := h.push(cmd)[0]
	if res.Status != StatusRejected {
		h.t.Fatalf("%v: got %+v, want rejected", cmd, res)
	}
	return res.Error.Code
}

func roundTrip(v any) M {
	b, err := json.Marshal(v)
	if err != nil {
		panic(err)
	}
	var m M
	if err := json.Unmarshal(b, &m); err != nil {
		panic(err)
	}
	return m
}

// row returns the stored row via a snapshot, decoded as a client would see it, or nil.
func (h *harness) row(table, id string) M {
	h.t.Helper()
	snap, err := h.s.Snapshot(h.ctx)
	if err != nil {
		h.t.Fatal(err)
	}
	for _, r := range snap.Tables[table] {
		if r["id"] == id {
			return roundTrip(r)
		}
	}
	return nil
}

func (h *harness) changeCount() int {
	h.t.Helper()
	res, err := h.s.Query(h.ctx, `SELECT COUNT(*) FROM changes`, nil)
	if err != nil {
		h.t.Fatal(err)
	}
	return int(res.Rows[0][0].(int64))
}

type rowChange struct {
	Table string `json:"table"`
	ID    string `json:"id"`
	Row   M      `json:"row"`
}

func changeRows(t *testing.T, res Result) []rowChange {
	t.Helper()
	var rows []rowChange
	if err := json.Unmarshal(res.Change.Rows, &rows); err != nil {
		t.Fatal(err)
	}
	return rows
}

// conflictsOf returns the conflict rows a change wrote, in order.
func conflictsOf(t *testing.T, res Result) []M {
	t.Helper()
	var out []M
	for _, r := range changeRows(t, res) {
		if r.Table == "conflicts" {
			out = append(out, r.Row)
		}
	}
	return out
}

// rulesOf lists the conflict rules a change recorded, in order.
func rulesOf(t *testing.T, res Result) []string {
	t.Helper()
	var out []string
	for _, c := range conflictsOf(t, res) {
		out = append(out, c["rule"].(string))
	}
	return out
}

// wantConflict checks a change recorded exactly one conflict, with that rule and detail, and
// that the row carries the full §7 contents.
func (h *harness) wantConflict(res Result, cmd M, rule string, detail M) M {
	h.t.Helper()
	cs := conflictsOf(h.t, res)
	if len(cs) != 1 {
		h.t.Fatalf("conflicts %v, want one %s", cs, rule)
	}
	c := cs[0]
	sent := M{}
	for k, v := range cmd {
		if k != "client_seq" {
			sent[k] = v
		}
	}
	want := M{
		"id": "c" + itoa(res.Seq) + "-0", "seq": float64(res.Seq), "client_id": h.client,
		"client_seq": float64(res.ClientSeq), "op": cmd["op"], "row_table": cmd["table"],
		"row_id": cmd["id"], "rule": rule, "command": roundTrip(sent), "detail": roundTrip(detail),
		"created_at": h.stamp(), "updated_at": h.stamp(), "deleted_at": nil,
	}
	if !reflect.DeepEqual(c, want) {
		h.t.Fatalf("conflict row\n got %v\nwant %v", c, want)
	}
	if stored := h.row("conflicts", c["id"].(string)); !reflect.DeepEqual(stored, want) {
		h.t.Fatalf("stored conflict %v differs from the change image", stored)
	}
	return c
}

func itoa(n int64) string { return strconv.FormatInt(n, 10) }
