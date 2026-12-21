package command

import (
	"strings"
	"testing"
)

func TestRejectCodes(t *testing.T) {
	h := newHarness(t)
	long := strings.Repeat("x", 65)
	cases := []struct {
		code string
		cmd  M
	}{
		{"bad_command", M{"op": 5, "table": "items", "id": "x"}},
		{"bad_command", M{"op": "delete", "id": "x"}},
		{"bad_command", M{"op": "put", "table": "items", "id": "x"}},
		{"bad_command", M{"op": "put", "table": "items", "id": "x", "values": []any{}}},
		{"bad_command", M{"op": "patch", "table": "items", "id": "x", "values": nil}},
		{"bad_command", M{"op": "delete", "table": "items", "id": "x", "values": M{}}},
		{"bad_command", M{"op": "put", "table": "items", "id": "x", "values": M{"title": "t"},
			"position": "a0"}},
		{"bad_command", M{"op": "move", "table": "areas", "id": "x", "values": M{"position": "a0"}}},
		{"bad_command", put("conflicts", "x", M{"rule": "x"})},
		{"bad_command", M{"op": "move", "table": "people", "id": "x", "position": "a0"}},

		{"bad_id", M{"op": "delete", "table": "items"}},
		{"bad_id", del("items", "has space")},
		{"bad_id", del("items", long)},
		{"bad_id", M{"op": "delete", "table": "items", "id": 7}},

		{"unknown_op", M{"op": "upsert", "table": "items", "id": "x"}},

		{"unknown_table", del("tasks", "x")},
		{"unknown_table", del("changes", "x")},
		{"unknown_table", del("meta", "x")},

		{"unknown_column", put("items", "x", M{"title": "t", "color": "blue"})},
		{"unknown_column", patch("people", "x", M{"body": "b"})},
		{"unknown_column", M{"op": "move", "table": "areas", "id": "x", "position": "a0", "area_id": nil}},

		{"missing_value", put("items", "x", M{"body": "b"})},
		{"missing_value", put("areas", "x", M{"color": "blue"})},
		{"missing_value", put("views", "x", M{"name": "v"})},
		{"missing_value", put("people", "x", M{})},
		{"missing_value", patch("items", "x", M{})},
		{"missing_value", M{"op": "move", "table": "items", "id": "x", "parent_id": nil}},
		{"missing_value", M{"op": "move", "table": "items", "id": "x", "area_id": nil, "position": "a0"}},
		{"missing_value", M{"op": "move", "table": "areas", "id": "x"}},
		{"missing_value", M{"op": "move", "table": "views", "id": "x"}},

		{"bad_value", task("x", "t", M{"title": 42})},
		{"bad_value", task("x", "t", M{"body": nil})},
		{"bad_value", put("areas", "x", M{"name": nil})},
		{"bad_value", task("x", "t", M{"status": "archived"})},
		{"bad_value", task("x", "t", M{"date": "2026-02-30"})},
		{"bad_value", task("x", "t", M{"date": "2026-1-1"})},
		{"bad_value", task("x", "t", M{"date": "2026-12-06T00:00:00Z"})},
		{"bad_value", task("x", "t", M{"assignee_id": "bad id"})},
		{"bad_value", task("x", "t", M{"parent_id": ""})},
		{"bad_value", task("x", "t", M{"position": ""})},
		{"bad_value", task("x", "t", M{"position": "a"})},
		{"bad_value", task("x", "t", M{"position": "a10"})},
		{"bad_value", task("x", "t", M{"position": "a" + strings.Repeat("V", 256)})},
		{"bad_value", task("x", "t", M{"position": nil})},
		{"bad_value", put("areas", "x", M{"name": "n", "color": "red"})},
		{"bad_value", put("areas", "x", M{"name": "n", "icon": "not-an-icon"})},
		{"bad_value", patch("areas", "x", M{"icon": 1})},
		{"bad_value", patch("people", "x", M{"avatar": ""})},
		{"bad_value", patch("people", "x", M{"avatar": 7})},
		{"bad_value", patch("people", "x", M{"avatar": "https://example.com/a.png"})},
		{"bad_value", patch("people", "x", M{"avatar": "data:image/gif;base64,R0lGOD=="})},
		{"bad_value", patch("people", "x", M{"avatar": "data:image/png;base64,"})},
		{"bad_value", patch("people", "x", M{"avatar": "data:image/png;base64,not base64!"})},
		{"bad_value", patch("people", "x", M{"avatar": "data:image/png," + "iVBORw0KGgo="})},
		{"bad_value", patch("people", "x", M{"avatar": "data:image/jpeg;base64," +
			strings.Repeat("A", 65536)})},
		{"bad_value", put("views", "x", M{"name": "v", "scope": M{"type": "area"}})},
		{"bad_value", put("views", "x", M{"name": "v", "scope": M{"type": "all", "id": "x"}})},
		{"bad_value", put("views", "x", M{"name": "v", "scope": M{"type": "everything"}})},
		{"bad_value", put("views", "x", M{"name": "v", "scope": "all"})},
		{"bad_value", put("views", "x", M{"name": "v", "scope": M{"type": "all"}, "filter": nil})},
		{"bad_value", put("views", "x", M{"name": "v", "scope": M{"type": "all"},
			"filter": M{"status": []any{"nope"}}})},
		{"bad_value", put("views", "x", M{"name": "v", "scope": M{"type": "all"},
			"filter": M{"date": M{"from": "yesterday"}}})},
		{"bad_value", put("views", "x", M{"name": "v", "scope": M{"type": "all"},
			"filter": M{"date": M{"since": "today"}}})},
		{"bad_value", put("views", "x", M{"name": "v", "scope": M{"type": "all"},
			"filter": M{"assignee": []any{"ok", "not ok"}}})},
		{"bad_value", put("views", "x", M{"name": "v", "scope": M{"type": "all"}, "filter": M{"bogus": 1}})},
		{"bad_value", put("views", "x", M{"name": "v", "scope": M{"type": "all"}, "sort": "-bogus"})},
		{"bad_value", put("views", "x", M{"name": "v", "scope": M{"type": "all"}, "group_by": "week"})},

		{"readonly_column", task("x", "t", M{"completed_at": "2026-01-01T00:00:00.000Z"})},
		{"readonly_column", task("x", "t", M{"deleted_at": nil})},
		{"readonly_column", put("areas", "x", M{"name": "n", "id": "x"})},
		{"readonly_column", patch("areas", "x", M{"created_at": "x"})},
		{"readonly_column", patch("areas", "x", M{"position": "a0"})},
		{"readonly_column", patch("items", "x", M{"parent_id": nil})},
		{"readonly_column", patch("items", "x", M{"area_id": nil})},
		{"readonly_column", M{"op": "move", "table": "items", "id": "x", "parent_id": nil, "area_id": nil,
			"title": "t"}},

		{"invalid_placement", task("x", "t", M{"parent_id": "y", "area_id": "z"})},
		{"invalid_placement", task("x", "t", M{"parent_id": "x"})},
		{"invalid_placement", moveItem("x", "y", "z")},
		{"invalid_placement", moveItem("x", "x", nil)},
		{"invalid_placement", put("areas", "x", M{"name": "n", "parent_id": "x"})},
		{"invalid_placement", M{"op": "move", "table": "areas", "id": "x", "parent_id": "x", "position": "a0"}},
	}
	before := h.changeCount()
	for _, c := range cases {
		res := h.push(c.cmd)[0]
		if res.Status != StatusRejected || res.Error.Code != c.code {
			t.Errorf("%v: got %s %+v, want rejected %s", c.cmd, res.Status, res.Error, c.code)
			continue
		}
		if res.Error.Message == "" {
			t.Errorf("%v: reject without a message", c.cmd)
		}
		// Rejects are pure functions of the command: resending gets the same verdict.
		if retry := h.push(withSeq(c.cmd, res.ClientSeq))[0]; retry.Status != StatusRejected ||
			retry.Error.Code != c.code {
			t.Errorf("%v: retry got %+v", c.cmd, retry)
		}
	}
	if after := h.changeCount(); after != before {
		t.Fatalf("rejected commands were logged: %d -> %d changes", before, after)
	}
}

func withSeq(cmd M, seq int64) M {
	out := M{"client_seq": seq}
	for k, v := range cmd {
		out[k] = v
	}
	return out
}

func TestSeqReused(t *testing.T) {
	h := newHarness(t)
	first := h.apply(M{"client_seq": 1, "op": "put", "table": "areas", "id": "a", "values": M{"name": "A"}})
	res := h.push(M{"client_seq": 1, "op": "put", "table": "areas", "id": "a", "values": M{"name": "B"}})[0]
	if res.Status != StatusRejected || res.Error.Code != "seq_reused" {
		t.Fatalf("got %+v", res)
	}
	if h.row("areas", "a")["name"] != "A" || h.changeCount() != 1 {
		t.Fatal("seq_reused command was applied")
	}
	// Another client may use the same client_seq.
	h.client = "client-b"
	other := h.apply(M{"client_seq": 1, "op": "put", "table": "areas", "id": "b", "values": M{"name": "B"}})
	if other.Seq == first.Seq {
		t.Fatal("dedupe is not per client")
	}
}

func TestBatchIsNotAtomic(t *testing.T) {
	h := newHarness(t)
	res := h.push(
		put("areas", "a", M{"name": "A"}),
		put("areas", "b", M{"name": 42}),
		M{"op": "explode", "table": "areas", "id": "c"},
		put("areas", "c", M{"name": "C"}),
	)
	got := []string{res[0].Status, res[1].Status, res[2].Status, res[3].Status}
	if strings.Join(got, ",") != "applied,rejected,rejected,applied" {
		t.Fatalf("statuses %v", got)
	}
	if res[1].Error.Code != "bad_value" || res[2].Error.Code != "unknown_op" {
		t.Fatalf("errors %+v %+v", res[1].Error, res[2].Error)
	}
	if h.changeCount() != 2 || res[3].Seq != res[0].Seq+1 {
		t.Fatalf("changes %d, seqs %d %d", h.changeCount(), res[0].Seq, res[3].Seq)
	}
}

func TestIdempotentRetry(t *testing.T) {
	h := newHarness(t)
	cmds := []M{
		{"client_seq": 1, "op": "put", "table": "areas", "id": "a", "values": M{"name": "A"}},
		{"client_seq": 2, "op": "patch", "table": "items", "id": "missing", "values": M{"title": "x"}},
		{"client_seq": 3, "op": "put", "table": "areas", "id": "b", "values": M{"name": 1}},
	}
	first := h.push(cmds...)
	snap1, _ := h.s.Snapshot(h.ctx)
	count := h.changeCount()
	published := len(h.published)

	h.tick()
	second := h.push(cmds...)
	for i := range 2 {
		if !second[i].Duplicate || second[i].Status != StatusApplied || second[i].Seq != first[i].Seq ||
			second[i].Change == nil || string(second[i].Change.Rows) != string(first[i].Change.Rows) {
			t.Errorf("result %d: %+v, want a duplicate of %+v", i, second[i], first[i])
		}
	}
	if second[2].Status != StatusRejected || second[2].Error.Code != "bad_value" {
		t.Errorf("rejected command on retry: %+v", second[2])
	}
	snap2, _ := h.s.Snapshot(h.ctx)
	if h.changeCount() != count || snap2.Cursor != snap1.Cursor || len(h.published) != published {
		t.Fatalf("retry wrote: changes %d->%d, cursor %d->%d, published %d->%d", count, h.changeCount(),
			snap1.Cursor, snap2.Cursor, published, len(h.published))
	}
	if len(snap2.Tables["conflicts"]) != len(snap1.Tables["conflicts"]) {
		t.Fatal("retry duplicated conflict rows")
	}
}

// Duplicates compare the canonical command, so key order and whitespace do not matter.
func TestDuplicateMatchesCanonicalCommand(t *testing.T) {
	h := newHarness(t)
	raw1 := `{"client_id":"c","schema_version":1,"commands":[{"client_seq":1,"op":"put","table":"views",` +
		`"id":"v","values":{"name":"V","scope":{"type":"all"},"filter":{"text":"a<b","status":["open"]}}}]}`
	raw2 := `{"commands":[{"values":{"filter":{"status":[ "open" ],"text":"a<b"},"scope":{"type":"all"},` +
		`"name":"V"},"id":"v","table":"views","op":"put","client_seq":1}],"client_id":"c","schema_version":1}`
	var results [][]Result
	for _, raw := range []string{raw1, raw2} {
		b, err := ParseBatch([]byte(raw), 1)
		if err != nil {
			t.Fatal(err)
		}
		res, err := h.e.Push(h.ctx, b)
		if err != nil {
			t.Fatal(err)
		}
		results = append(results, res)
	}
	if !results[1][0].Duplicate || results[1][0].Seq != results[0][0].Seq {
		t.Fatalf("reordered resend: %+v", results[1][0])
	}
	want := `{"id":"v","op":"put","table":"views","values":{"filter":{"status":["open"],"text":"a<b"},` +
		`"name":"V","scope":{"type":"all"}}}`
	if got := string(results[0][0].Change.Command); got != want {
		t.Fatalf("canonical command\n got %s\nwant %s", got, want)
	}
}

func TestParseBatchEnvelope(t *testing.T) {
	bad := map[string]string{
		"not json":            `{`,
		"not an object":       `[]`,
		"trailing data":       `{"client_id":"c","schema_version":1,"commands":[]} {}`,
		"missing client_id":   `{"schema_version":1,"commands":[]}`,
		"empty client_id":     `{"client_id":"","schema_version":1,"commands":[]}`,
		"long client_id":      `{"client_id":"` + strings.Repeat("é", 201) + `","schema_version":1,"commands":[]}`,
		"client_id type":      `{"client_id":1,"schema_version":1,"commands":[]}`,
		"missing version":     `{"client_id":"c","commands":[]}`,
		"zero version":        `{"client_id":"c","schema_version":0,"commands":[]}`,
		"fraction version":    `{"client_id":"c","schema_version":1.5,"commands":[]}`,
		"newer version":       `{"client_id":"c","schema_version":2,"commands":[]}`,
		"missing commands":    `{"client_id":"c","schema_version":1}`,
		"commands not array":  `{"client_id":"c","schema_version":1,"commands":{}}`,
		"command not object":  `{"client_id":"c","schema_version":1,"commands":["x"]}`,
		"missing client_seq":  `{"client_id":"c","schema_version":1,"commands":[{"op":"delete"}]}`,
		"zero client_seq":     `{"client_id":"c","schema_version":1,"commands":[{"client_seq":0}]}`,
		"negative client_seq": `{"client_id":"c","schema_version":1,"commands":[{"client_seq":-3}]}`,
		"fraction client_seq": `{"client_id":"c","schema_version":1,"commands":[{"client_seq":1.5}]}`,
		"string client_seq":   `{"client_id":"c","schema_version":1,"commands":[{"client_seq":"1"}]}`,
		"repeated client_seq": `{"client_id":"c","schema_version":1,"commands":[{"client_seq":4},{"client_seq":4}]}`,
		"unknown field":       `{"client_id":"c","schema_version":1,"commands":[],"atomic":true}`,
	}
	for name, body := range bad {
		if _, err := ParseBatch([]byte(body), 1); err == nil {
			t.Errorf("%s: accepted", name)
		} else if _, ok := err.(*EnvelopeError); !ok {
			t.Errorf("%s: error %T, want *EnvelopeError", name, err)
		}
	}
	b, err := ParseBatch([]byte(`{"client_id":"`+strings.Repeat("é", 200)+`","schema_version":1,`+
		`"commands":[{"client_seq":9,"op":"x"},{"client_seq":2}]}`), 1)
	if err != nil || len(b.Commands) != 2 || b.Commands[0].ClientSeq != 9 || b.Commands[1].ClientSeq != 2 {
		t.Fatalf("valid envelope: %+v %v", b, err)
	}
}
