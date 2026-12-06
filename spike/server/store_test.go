package main

import (
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"
)

func openTestStore(t *testing.T) *Store {
	t.Helper()
	s, err := Open(filepath.Join(t.TempDir(), "spike.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Close() })
	return s
}

func batch(t *testing.T, s string) []json.RawMessage {
	t.Helper()
	var raws []json.RawMessage
	if err := json.Unmarshal([]byte(s), &raws); err != nil {
		t.Fatal(err)
	}
	return raws
}

func statusList(results []Result) string {
	out := make([]string, len(results))
	for i, r := range results {
		out[i] = r.Status
	}
	return strings.Join(out, ",")
}

func TestApplyIsIdempotentAndResolvesTrashedParent(t *testing.T) {
	s := openTestStore(t)
	cmds := batch(t, `[
		{"client_seq":1,"op":"put","table":"items","id":"p","values":{"title":"P"}},
		{"client_seq":2,"op":"delete","table":"items","id":"p"},
		{"client_seq":3,"op":"patch","table":"items","id":"p","values":{"title":42}},
		{"client_seq":4,"op":"put","table":"items","id":"t","values":{"title":"T","parent_id":"p"}}
	]`)
	first, err := s.Apply("a", cmds)
	if err != nil {
		t.Fatal(err)
	}
	if got := statusList(first); got != "applied,applied,rejected,applied" {
		t.Fatalf("first statuses = %s", got)
	}
	if got := first[3].Conflicts; len(got) != 1 || got[0] != ruleParentInTrash {
		t.Fatalf("conflicts = %v", got)
	}

	again, err := s.Apply("a", cmds)
	if err != nil {
		t.Fatal(err)
	}
	if got := statusList(again); got != "duplicate,duplicate,rejected,duplicate" {
		t.Fatalf("retry statuses = %s", got)
	}
	for _, i := range []int{0, 1, 3} {
		if again[i].Seq != first[i].Seq {
			t.Fatalf("duplicate %d seq = %d, want %d", i, again[i].Seq, first[i].Seq)
		}
	}
	if got := again[3].Conflicts; len(got) != 1 || got[0] != ruleParentInTrash {
		t.Fatalf("duplicate lost its conflict: %v", got)
	}

	reused, err := s.Apply("a", batch(t, `[{"client_seq":1,"op":"put","table":"items","id":"p","values":{"title":"other"}}]`))
	if err != nil {
		t.Fatal(err)
	}
	if reused[0].Status != "rejected" {
		t.Fatalf("reused client_seq = %+v", reused[0])
	}

	snap, err := s.Snapshot()
	if err != nil {
		t.Fatal(err)
	}
	if snap.Cursor != 3 {
		t.Fatalf("cursor = %d, want 3 (rejects and duplicates are not logged)", snap.Cursor)
	}
	task := snap.Tables.Items[1]
	if task.ID != "t" || task.ParentID != nil {
		t.Fatalf("task = %+v, want an Inbox root", task)
	}
	if len(snap.Tables.Conflicts) != 1 || snap.Tables.Conflicts[0].Original != `{"parent_id":"p"}` {
		t.Fatalf("conflicts = %+v", snap.Tables.Conflicts)
	}
}

func TestParseCommandRejectsMalformed(t *testing.T) {
	cases := map[string]string{
		`42`: "JSON object",
		`{"op":"put","table":"items","id":"x","values":{}}`:                                  "client_seq",
		`{"client_seq":1.5,"op":"put","table":"items","id":"x","values":{}}`:                 "client_seq",
		`{"client_seq":1,"op":"upsert","table":"items","id":"x"}`:                            "unknown op",
		`{"client_seq":1,"op":"put","table":"people","id":"x","values":{}}`:                  "unknown table",
		`{"client_seq":1,"op":"put","table":"conflicts","id":"x","values":{}}`:               "server-owned",
		`{"client_seq":1,"op":"put","table":"items","values":{}}`:                            "id must be",
		`{"client_seq":1,"op":"patch","table":"items","id":"x","values":{"title":1}}`:        "title must be a string",
		`{"client_seq":1,"op":"patch","table":"items","id":"x","values":{"status":"x"}}`:     "status must be",
		`{"client_seq":1,"op":"patch","table":"items","id":"x","values":{"created_at":"x"}}`: "server-owned",
		`{"client_seq":1,"op":"patch","table":"items","id":"x","values":{"parent_id":null}}`: "read-only",
		`{"client_seq":1,"op":"move","table":"items","id":"x"}`:                              "move takes",
		`{"client_seq":1,"op":"delete","table":"items","id":"x","values":{}}`:                "delete takes",
		`{"client_seq":1,"op":"delete","table":"items","id":"x","extra":true}`:               "unknown field",
	}
	for raw, want := range cases {
		if _, err := parseCommand(json.RawMessage(raw)); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%s: err = %v, want %q", raw, err, want)
		}
	}
}
