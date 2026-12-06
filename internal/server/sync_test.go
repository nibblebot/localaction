package server

import (
	"bufio"
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"maps"
	"net/http"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

type tables = map[string]map[string]M

type pending struct {
	seq int64
	cmd M
}

// replica is a minimal sync client following contract §5: snapshot bootstrap, an outbox of
// commands re-applied over the server rows, push, and the SSE feed applied in seq order.
type replica struct {
	t   *testing.T
	url string
	id  string

	mu       sync.Mutex
	base     tables
	cursor   int64
	next     int64
	outbox   []pending
	acked    map[int64]int64 // client_seq -> seq from a push response
	rejected []pending

	cancel context.CancelFunc
	done   chan struct{}
}

func newReplica(t *testing.T, url, id string) *replica {
	r := &replica{t: t, url: url, id: id, acked: map[int64]int64{}}
	t.Cleanup(r.disconnect)
	return r
}

func (r *replica) request(method, path string, body any) (*http.Response, error) {
	var rd *bytes.Reader
	if body != nil {
		data, _ := json.Marshal(body)
		rd = bytes.NewReader(data)
	} else {
		rd = bytes.NewReader(nil)
	}
	req, _ := http.NewRequest(method, r.url+path, rd)
	req.Header.Set("Authorization", "Bearer "+testToken)
	return http.DefaultClient.Do(req)
}

func (r *replica) bootstrap() {
	r.t.Helper()
	resp, err := r.request("GET", "/api/v1/snapshot", nil)
	if err != nil {
		r.t.Fatal(err)
	}
	defer resp.Body.Close()
	var snap struct {
		Cursor int64          `json:"cursor"`
		Tables map[string][]M `json:"tables"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&snap); err != nil {
		r.t.Fatal(err)
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	r.base, r.cursor = rowsByID(snap.Tables), snap.Cursor
	r.retire()
}

func rowsByID(in map[string][]M) tables {
	out := tables{}
	for table, rows := range in {
		out[table] = map[string]M{}
		for _, row := range rows {
			out[table][row["id"].(string)] = row
		}
	}
	return out
}

// connect streams the feed from the cursor until disconnect.
func (r *replica) connect() {
	r.t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	r.mu.Lock()
	after := r.cursor
	r.mu.Unlock()
	req, _ := http.NewRequestWithContext(ctx, "GET", r.url+"/api/v1/changes?after="+strconv.FormatInt(after, 10), nil)
	req.Header.Set("Authorization", "Bearer "+testToken)
	req.Header.Set("Accept", "text/event-stream")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		cancel()
		r.t.Fatal(err)
	}
	r.cancel, r.done = cancel, make(chan struct{})
	go func() {
		defer close(r.done)
		defer resp.Body.Close()
		sc := bufio.NewScanner(resp.Body)
		sc.Buffer(make([]byte, 1<<20), 1<<20)
		var name string
		for sc.Scan() {
			line := sc.Text()
			switch {
			case strings.HasPrefix(line, "event: "):
				name = strings.TrimPrefix(line, "event: ")
			case strings.HasPrefix(line, "data: ") && name == "change":
				r.applyChange([]byte(strings.TrimPrefix(line, "data: ")))
			case strings.HasPrefix(line, "data: ") && name == "reset":
				r.t.Errorf("%s: unexpected reset %s", r.id, line)
			}
		}
	}()
}

func (r *replica) disconnect() {
	if r.cancel != nil {
		r.cancel()
		<-r.done
		r.cancel = nil
	}
}

func (r *replica) applyChange(data []byte) {
	var ch struct {
		Seq       int64  `json:"seq"`
		ClientID  string `json:"client_id"`
		ClientSeq int64  `json:"client_seq"`
		Rows      []struct {
			Table string `json:"table"`
			ID    string `json:"id"`
			Row   M      `json:"row"`
		} `json:"rows"`
	}
	if err := json.Unmarshal(data, &ch); err != nil {
		r.t.Errorf("%s: bad change %s", r.id, data)
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if ch.Seq != r.cursor+1 {
		r.t.Errorf("%s: change %d after cursor %d", r.id, ch.Seq, r.cursor)
	}
	for _, rc := range ch.Rows {
		if rc.Row == nil {
			delete(r.base[rc.Table], rc.ID)
		} else {
			r.base[rc.Table][rc.ID] = rc.Row
		}
	}
	r.cursor = ch.Seq
	if ch.ClientID == r.id {
		r.outbox = slicesDelete(r.outbox, ch.ClientSeq)
	}
	r.retire()
}

func slicesDelete(out []pending, seq int64) []pending {
	for i, p := range out {
		if p.seq == seq {
			return append(out[:i:i], out[i+1:]...)
		}
	}
	return out
}

// retire drops outbox commands whose push result's seq the base already contains.
func (r *replica) retire() {
	kept := r.outbox[:0:0]
	for _, p := range r.outbox {
		if seq, ok := r.acked[p.seq]; !ok || seq > r.cursor {
			kept = append(kept, p)
		}
	}
	r.outbox = kept
}

// write applies a command optimistically by queueing it; visible() shows it at once.
func (r *replica) write(cmd M) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.next++
	r.outbox = append(r.outbox, pending{seq: r.next, cmd: cmd})
}

// flush pushes every pending command with its original client_seq.
func (r *replica) flush() {
	r.t.Helper()
	r.mu.Lock()
	var cmds []M
	for _, p := range r.outbox {
		c := maps.Clone(p.cmd)
		c["client_seq"] = p.seq
		cmds = append(cmds, c)
	}
	r.mu.Unlock()
	if len(cmds) == 0 {
		return
	}
	resp, err := r.request("POST", "/api/v1/push", M{"client_id": r.id, "schema_version": 1, "commands": cmds})
	if err != nil {
		r.t.Fatal(err)
	}
	defer resp.Body.Close()
	var body struct {
		Results []struct {
			ClientSeq int64  `json:"client_seq"`
			Status    string `json:"status"`
			Seq       int64  `json:"seq"`
		} `json:"results"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil || resp.StatusCode != http.StatusOK {
		r.t.Fatalf("%s push: %d %v", r.id, resp.StatusCode, err)
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, res := range body.Results {
		if res.Status == "rejected" {
			for _, p := range r.outbox {
				if p.seq == res.ClientSeq {
					r.rejected = append(r.rejected, p)
				}
			}
			r.outbox = slicesDelete(r.outbox, res.ClientSeq)
			continue
		}
		r.acked[res.ClientSeq] = res.Seq
	}
	r.retire()
}

// visible is the base with every pending command re-applied in client_seq order.
func (r *replica) visible() tables {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := tables{}
	for table, rows := range r.base {
		out[table] = map[string]M{}
		for id, row := range rows {
			out[table][id] = maps.Clone(row)
		}
	}
	for _, p := range r.outbox {
		table, id := p.cmd["table"].(string), p.cmd["id"].(string)
		row := out[table][id]
		switch p.cmd["op"] {
		case "put":
			if row == nil {
				row = M{"id": id}
				maps.Copy(row, p.cmd["values"].(M))
				out[table][id] = row
			}
		case "patch":
			if row != nil {
				maps.Copy(row, p.cmd["values"].(M))
			}
		case "move":
			if row != nil {
				for _, k := range []string{"parent_id", "area_id", "position"} {
					if v, ok := p.cmd[k]; ok {
						row[k] = v
					}
				}
			}
		case "delete":
			if row != nil && row["deleted_at"] == nil {
				row["deleted_at"] = "pending"
			}
		case "restore":
			if row != nil {
				row["deleted_at"] = nil
			}
		}
	}
	return out
}

func (r *replica) synced(latest int64) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.outbox) == 0 && r.cursor == latest
}

func waitSynced(t *testing.T, e *env, rs ...*replica) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		_, latest, err := e.store.LogBounds(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		all := true
		for _, r := range rs {
			all = all && r.synced(latest)
		}
		if all {
			return
		}
		if time.Now().After(deadline) {
			for _, r := range rs {
				t.Logf("%s: cursor %d outbox %d (latest %d)", r.id, r.cursor, len(r.outbox), latest)
			}
			t.Fatal("replicas did not sync")
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func serverTables(t *testing.T, e *env) tables {
	t.Helper()
	status, snap := e.get("/api/v1/snapshot")
	if status != http.StatusOK {
		t.Fatal(status)
	}
	raw := map[string][]M{}
	for table, rows := range snap["tables"].(M) {
		for _, row := range rows.([]any) {
			raw[table] = append(raw[table], row.(M))
		}
		if raw[table] == nil {
			raw[table] = []M{}
		}
	}
	return rowsByID(raw)
}

func item(task tables, id string) M { return task["items"][id] }

func TestTwoOfflineClientsConverge(t *testing.T) {
	e := newEnv(t)
	a, b := newReplica(t, e.url, "client-a"), newReplica(t, e.url, "client-b")
	a.bootstrap()
	a.connect()
	a.write(M{"op": "put", "table": "areas", "id": "home", "values": M{"name": "Home"}})
	a.write(M{"op": "put", "table": "items", "id": "proj", "values": M{"kind": "project", "title": "Garden", "area_id": "home"}})
	a.write(M{"op": "put", "table": "items", "id": "t1", "values": M{"kind": "task", "title": "Paint", "parent_id": "proj"}})
	a.write(M{"op": "put", "table": "items", "id": "t2", "values": M{"kind": "task", "title": "Call"}})
	a.flush()
	waitSynced(t, e, a)
	b.bootstrap()
	b.connect()
	waitSynced(t, e, a, b)
	if !reflect.DeepEqual(a.base, b.base) {
		t.Fatal("replicas differ before going offline")
	}

	a.disconnect()
	b.disconnect()
	baseBefore := serverTables(t, e)

	a.write(M{"op": "patch", "table": "items", "id": "t1", "values": M{"title": "Paint the fence"}})
	a.write(M{"op": "patch", "table": "items", "id": "t1", "values": M{"body": "white"}})
	a.write(M{"op": "delete", "table": "items", "id": "proj"})
	a.write(M{"op": "put", "table": "items", "id": "a-new", "values": M{"kind": "task", "title": "From A"}})

	b.write(M{"op": "patch", "table": "items", "id": "t1", "values": M{"title": "Paint the shed"}})
	b.write(M{"op": "patch", "table": "items", "id": "t1", "values": M{"date": "2026-12-24"}})
	b.write(M{"op": "put", "table": "items", "id": "b-child", "values": M{"kind": "task", "title": "Seeds", "parent_id": "proj"}})
	b.write(M{"op": "put", "table": "people", "id": "pb", "values": M{"name": "Bea"}})
	b.write(M{"op": "patch", "table": "items", "id": "t2", "values": M{"assignee_id": "pb"}})
	b.write(M{"op": "move", "table": "items", "id": "t2", "parent_id": nil, "area_id": "home"})

	if got := item(a.visible(), "t1")["title"]; got != "Paint the fence" {
		t.Fatalf("A sees %v offline", got)
	}
	if got := item(b.visible(), "b-child")["parent_id"]; got != "proj" {
		t.Fatalf("B sees its child under %v offline", got)
	}
	if !reflect.DeepEqual(a.base, baseBefore) || !reflect.DeepEqual(b.base, baseBefore) {
		t.Fatal("offline writes touched the base")
	}

	// Reconnect: A first, so B's edits land later in server order. B's first push "loses" its
	// response and is resent whole; dedupe makes that safe.
	a.connect()
	a.flush()
	b.connect()
	b.flush()
	b.flush()
	waitSynced(t, e, a, b)

	server := serverTables(t, e)
	if !reflect.DeepEqual(a.base, server) || !reflect.DeepEqual(b.base, server) {
		t.Fatalf("replicas differ from the server\nA %v\nB %v\nS %v", a.base, b.base, server)
	}
	if !reflect.DeepEqual(a.visible(), server) || !reflect.DeepEqual(b.visible(), server) {
		t.Fatal("pending commands remain visible after sync")
	}
	if len(a.rejected)+len(b.rejected) != 0 {
		t.Fatalf("rejected: %v %v", a.rejected, b.rejected)
	}

	t1 := item(server, "t1")
	if t1["title"] != "Paint the shed" || t1["body"] != "white" || t1["date"] != "2026-12-24" {
		t.Fatalf("t1 %v: same field takes the later command, disjoint fields both survive", t1)
	}
	if item(server, "proj")["deleted_at"] == nil || item(server, "a-new") == nil {
		t.Fatal("A's delete or create is missing")
	}
	if c := item(server, "b-child"); c["parent_id"] != nil || c["area_id"] != nil {
		t.Fatalf("child created under a trashed project: %v, want an Inbox root", c)
	}
	if t2 := item(server, "t2"); t2["assignee_id"] != "pb" || t2["area_id"] != "home" {
		t.Fatalf("t2 %v", t2)
	}
	// B edited t1 after A trashed its project (applied, flagged) and created a child under it
	// (landed in the Inbox). Both replicas hold the same conflict rows.
	var rules []string
	for _, c := range slices.SortedFunc(maps.Values(server["conflicts"]), func(x, y M) int {
		return cmp.Compare(x["seq"].(float64), y["seq"].(float64))
	}) {
		if c["client_id"] != "client-b" {
			t.Fatalf("conflict from %v", c["client_id"])
		}
		rules = append(rules, c["rule"].(string))
		if c["rule"] == "placement_trashed" && !reflect.DeepEqual(c["detail"], M{"parent_id": "proj"}) {
			t.Fatalf("placement detail %v", c["detail"])
		}
	}
	if !slices.Equal(rules, []string{"edit_in_trash", "edit_in_trash", "placement_trashed"}) {
		t.Fatalf("conflict rules %v", rules)
	}
	status, page := e.get("/api/v1/changes?after=0&limit=1000")
	if status != http.StatusOK || len(page["changes"].([]any)) != 14 {
		t.Fatalf("%d changes logged, want one per distinct command (14)", len(page["changes"].([]any)))
	}
}
