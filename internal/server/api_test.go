package server

import (
	"io"
	"net/http"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/nibblebot/localaction/internal/command"
	"github.com/nibblebot/localaction/internal/contract"
)

func TestAuth(t *testing.T) {
	e := newEnv(t)
	routes := [][2]string{
		{"GET", "/api/v1/snapshot"}, {"POST", "/api/v1/push"}, {"GET", "/api/v1/changes?after=0"},
		{"POST", "/api/v1/query"}, {"GET", "/api/v1/schema"}, {"GET", "/api/v1/export"},
		{"GET", "/api/v1/nope"},
	}
	for _, r := range routes {
		for _, token := range []string{"-", "wrong", testToken + "x", ""} {
			status, body := e.do(r[0], r[1], nil, token)
			if status != http.StatusUnauthorized || errorCode(t, body) != "unauthorized" {
				t.Errorf("%s %s with token %q: %d %v", r[0], r[1], token, status, body)
			}
		}
	}
	req, _ := http.NewRequest("GET", e.url+"/api/v1/schema", nil)
	req.Header.Set("Authorization", "Basic "+testToken)
	if resp, err := http.DefaultClient.Do(req); err != nil || resp.StatusCode != http.StatusUnauthorized {
		t.Errorf("Basic scheme accepted: %v %v", resp, err)
	}

	status, body := e.do("GET", "/api/v1/health", nil, "-")
	if status != http.StatusOK || !reflect.DeepEqual(body, M{"ok": true, "schema_version": float64(contract.SchemaVersion())}) {
		t.Fatalf("health: %d %v", status, body)
	}
	if status, _ := e.do("GET", "/api/v1/schema", nil, testToken); status != http.StatusOK {
		t.Fatalf("valid token refused: %d", status)
	}
	status, body = e.get("/api/v1/nope")
	if status != http.StatusNotFound || errorCode(t, body) != "not_found" {
		t.Fatalf("unknown API route: %d %v", status, body)
	}
	status, body = e.do("DELETE", "/api/v1/snapshot", nil, testToken)
	if status != http.StatusNotFound || errorCode(t, body) != "not_found" {
		t.Fatalf("wrong method: %d %v", status, body)
	}
}

func TestPushEnvelopeErrors(t *testing.T) {
	e := newEnv(t)
	for name, body := range map[string]string{
		"bad json":           `{"client_id":`,
		"missing client_id":  `{"schema_version":1,"commands":[]}`,
		"commands not array": `{"client_id":"c","schema_version":1,"commands":"x"}`,
		"bad client_seq":     `{"client_id":"c","schema_version":1,"commands":[{"client_seq":0}]}`,
		"repeated seq":       `{"client_id":"c","schema_version":1,"commands":[{"client_seq":1},{"client_seq":1}]}`,
		"newer schema":       `{"client_id":"c","schema_version":` + strconv.Itoa(contract.SchemaVersion()+1) + `,"commands":[]}`,
	} {
		status, resp := e.do("POST", "/api/v1/push", body, testToken)
		if status != http.StatusBadRequest || errorCode(t, resp) != "bad_request" {
			t.Errorf("%s: %d %v", name, status, resp)
		}
	}

	huge := `{"client_id":"c","schema_version":1,"commands":[],"pad":"` + strings.Repeat("x", command.MaxPushBytes) + `"}`
	if status, resp := e.do("POST", "/api/v1/push", huge, testToken); status != http.StatusRequestEntityTooLarge ||
		errorCode(t, resp) != "too_large" {
		t.Errorf("4 MiB body: %d %v", status, resp)
	}
	cmds := make([]M, command.MaxCommands+1)
	for i := range cmds {
		cmds[i] = areaPut(i+1, "a")
	}
	status, resp := e.do("POST", "/api/v1/push", M{"client_id": "c", "schema_version": 1, "commands": cmds}, testToken)
	if status != http.StatusRequestEntityTooLarge || errorCode(t, resp) != "too_large" {
		t.Errorf("501 commands: %d %v", status, resp)
	}
	if _, snap := e.get("/api/v1/snapshot"); snap["cursor"] != float64(0) {
		t.Fatal("a failed envelope applied commands")
	}
}

func TestPushResults(t *testing.T) {
	e := newEnv(t)
	status, body := e.do("POST", "/api/v1/push", M{"client_id": "c", "schema_version": 1, "commands": []M{
		areaPut(7, "a"),
		{"client_seq": 8, "op": "put", "table": "areas", "id": "b", "values": M{"name": 1}},
	}}, testToken)
	if status != http.StatusOK || body["schema_version"] != float64(contract.SchemaVersion()) {
		t.Fatalf("push: %d %v", status, body)
	}
	results := body["results"].([]any)
	applied, rejected := results[0].(M), results[1].(M)
	change := applied["change"].(M)
	if applied["status"] != "applied" || applied["client_seq"] != float64(7) || applied["seq"] != float64(1) ||
		applied["duplicate"] != nil || change["seq"] != float64(1) || change["client_id"] != "c" ||
		change["client_seq"] != float64(7) {
		t.Fatalf("applied result %v", applied)
	}
	if want := (M{"op": "put", "table": "areas", "id": "a", "values": M{"name": "a"}}); !reflect.DeepEqual(change["command"], want) {
		t.Fatalf("change command %v", change["command"])
	}
	rows := change["rows"].([]any)
	if len(rows) != 1 || rows[0].(M)["table"] != "areas" || rows[0].(M)["row"].(M)["name"] != "a" {
		t.Fatalf("change rows %v", rows)
	}
	if rejected["status"] != "rejected" || rejected["error"].(M)["code"] != "bad_value" || rejected["seq"] != nil {
		t.Fatalf("rejected result %v", rejected)
	}

	dup := e.push("c", areaPut(7, "a"))[0]
	if dup["status"] != "applied" || dup["duplicate"] != true || dup["seq"] != float64(1) ||
		!reflect.DeepEqual(dup["change"], applied["change"]) {
		t.Fatalf("duplicate %v", dup)
	}
}

func TestPushInternalError(t *testing.T) {
	e := newEnv(t)
	e.store.Close()
	status, body := e.do("POST", "/api/v1/push", M{"client_id": "c", "schema_version": 1,
		"commands": []M{areaPut(1, "a")}}, testToken)
	if status != http.StatusInternalServerError || errorCode(t, body) != "internal" {
		t.Fatalf("push on a closed store: %d %v", status, body)
	}
}

func TestSnapshotShape(t *testing.T) {
	e := newEnv(t)
	e.push("c", areaPut(1, "a"), M{"client_seq": 2, "op": "delete", "table": "areas", "id": "a"})
	status, snap := e.get("/api/v1/snapshot")
	if status != http.StatusOK {
		t.Fatal(status)
	}
	if snap["server_id"] != e.store.ServerID() || snap["schema_version"] != float64(contract.SchemaVersion()) || snap["cursor"] != float64(2) {
		t.Fatalf("snapshot header %v", snap)
	}
	tables := snap["tables"].(M)
	var names []string
	for name := range tables {
		names = append(names, name)
	}
	slices.Sort(names)
	if !reflect.DeepEqual(names, []string{"areas", "conflicts", "items", "people", "views"}) {
		t.Fatalf("tables %v", names)
	}
	if items := tables["items"].([]any); len(items) != 0 {
		t.Fatalf("items %v, want an empty array", items)
	}
	area := tables["areas"].([]any)[0].(M)
	if area["deleted_at"] == nil || len(area) != 10 {
		t.Fatalf("deleted area missing or incomplete: %v", area)
	}
	view := tables["views"].([]any)[0].(M)
	if _, ok := view["scope"].(M); !ok {
		t.Fatalf("view scope travels as %T", view["scope"])
	}
}

func TestExport(t *testing.T) {
	e := newEnv(t)
	e.push("c", areaPut(1, "a"), areaPut(2, "b"), M{"client_seq": 3, "op": "delete", "table": "areas", "id": "b"},
		areaPut(4, "a")) // row_exists conflict
	_, snap := e.get("/api/v1/snapshot")
	_, page := e.get("/api/v1/changes?after=0&limit=1000")
	export := func() M {
		t.Helper()
		status, exp := e.get("/api/v1/export")
		if status != http.StatusOK {
			t.Fatalf("export: %d %v", status, exp)
		}
		return exp
	}
	seqs := func(exp M) []float64 {
		t.Helper()
		changes, ok := exp["changes"].([]any)
		if !ok {
			t.Fatalf("changes %v is not an array", exp["changes"])
		}
		out := []float64{}
		for _, c := range changes {
			out = append(out, c.(M)["seq"].(float64))
		}
		return out
	}

	exp := export()
	var keys []string
	for k := range exp {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	if !slices.Equal(keys, []string{"changes", "cursor", "exported_at", "schema_version", "server_id", "tables"}) {
		t.Fatalf("export keys %v", keys)
	}
	if exp["schema_version"] != float64(contract.SchemaVersion()) || exp["server_id"] != e.store.ServerID() ||
		exp["cursor"] != float64(4) {
		t.Fatalf("export header %v %v %v", exp["schema_version"], exp["server_id"], exp["cursor"])
	}
	if !reflect.DeepEqual(exp["tables"], snap["tables"]) {
		t.Fatalf("export tables %v, snapshot tables %v", exp["tables"], snap["tables"])
	}
	if c := exp["tables"].(M)["conflicts"].([]any); len(c) != 1 || c[0].(M)["rule"] != "row_exists" {
		t.Fatalf("conflicts %v", c)
	}
	if !slices.Equal(seqs(exp), []float64{1, 2, 3, 4}) || !reflect.DeepEqual(exp["changes"], page["changes"]) {
		t.Fatalf("export changes %v, log %v", exp["changes"], page["changes"])
	}
	at, _ := exp["exported_at"].(string)
	if ts, err := time.Parse(command.TimeLayout, at); err != nil || ts.Format(command.TimeLayout) != at {
		t.Fatalf("exported_at %q: %v", at, err)
	}

	// The log may be trimmed from the front; the cursor stays the latest seq.
	if err := e.store.TrimChangesBefore(t.Context(), 3); err != nil {
		t.Fatal(err)
	}
	exp = export()
	if exp["cursor"] != float64(4) || !slices.Equal(seqs(exp), []float64{3, 4}) ||
		!reflect.DeepEqual(exp["changes"], page["changes"].([]any)[2:]) {
		t.Fatalf("trimmed log: cursor %v, changes %v", exp["cursor"], exp["changes"])
	}
	if err := e.store.TrimChangesBefore(t.Context(), 5); err != nil {
		t.Fatal(err)
	}
	if exp = export(); exp["cursor"] != float64(4) || !slices.Equal(seqs(exp), []float64{}) {
		t.Fatalf("empty log: cursor %v, changes %v", exp["cursor"], exp["changes"])
	}
}

func TestChangesJSONPaging(t *testing.T) {
	e := newEnv(t)
	var cmds []M
	for i := 1; i <= 105; i++ {
		cmds = append(cmds, areaPut(i, "a"+strconv.Itoa(i)))
	}
	e.push("c", cmds...)
	check := func(path string, n int, cursor float64, more bool, firstSeq float64) {
		t.Helper()
		status, body := e.get(path)
		changes := body["changes"].([]any)
		if status != http.StatusOK || len(changes) != n || body["cursor"] != cursor || body["more"] != more {
			t.Fatalf("%s: %d, %d changes, cursor %v, more %v", path, status, len(changes), body["cursor"], body["more"])
		}
		if n > 0 && changes[0].(M)["seq"] != firstSeq {
			t.Fatalf("%s: first seq %v", path, changes[0].(M)["seq"])
		}
	}
	check("/api/v1/changes?after=0", 100, 100, true, 1)
	check("/api/v1/changes?after=100", 5, 105, false, 101)
	check("/api/v1/changes?after=2&limit=3", 3, 5, true, 3)
	check("/api/v1/changes?after=104&limit=1000", 1, 105, false, 105)
	check("/api/v1/changes?after=105", 0, 105, false, 0)
	check("/api/v1/changes?after=200", 0, 200, false, 0)
	for _, q := range []string{"", "after=-1", "after=x", "after=0&limit=0", "after=0&limit=1001", "after=0&limit=x"} {
		status, body := e.get("/api/v1/changes?" + q)
		if status != http.StatusBadRequest || errorCode(t, body) != "bad_request" {
			t.Errorf("?%s: %d %v", q, status, body)
		}
	}
}

func TestQueryEndpoint(t *testing.T) {
	e := newEnv(t)
	status, body := e.do("POST", "/api/v1/query",
		M{"sql": "SELECT id, scope, 1.5 AS f, ? AS n, ? AS s FROM views WHERE id = ?", "args": []any{7, nil, "trash"}}, testToken)
	if status != http.StatusOK {
		t.Fatalf("select: %d %v", status, body)
	}
	want := M{"columns": []any{"id", "scope", "f", "n", "s"}, "rows": []any{[]any{"trash", `{"type":"trash"}`, 1.5, float64(7), nil}}}
	if !reflect.DeepEqual(body, want) {
		t.Fatalf("select: %v", body)
	}
	for _, sql := range []string{
		"INSERT INTO people (id, name, created_at, updated_at) VALUES ('p', 'n', 't', 't')",
		"UPDATE views SET name = 'x'",
		"DELETE FROM views",
		"ATTACH ':memory:' AS m",
		"PRAGMA user_version = 3",
		"PRAGMA query_only = OFF",
	} {
		status, body := e.do("POST", "/api/v1/query", M{"sql": sql}, testToken)
		if status != http.StatusBadRequest || errorCode(t, body) != "read_only" {
			t.Errorf("%s: %d %v", sql, status, body)
		}
	}
	if status, body := e.do("POST", "/api/v1/query", M{"sql": "SELEC 1"}, testToken); status != http.StatusBadRequest ||
		errorCode(t, body) != "query_error" {
		t.Errorf("syntax error: %d %v", status, body)
	}
	for _, req := range []any{M{"sql": ""}, M{"sql": "SELECT ?", "args": []any{M{}}}, `{"sql": 1}`, M{"sql": "SELECT 1", "x": 1}} {
		if status, body := e.do("POST", "/api/v1/query", req, testToken); status != http.StatusBadRequest ||
			errorCode(t, body) != "bad_request" {
			t.Errorf("%v: %d %v", req, status, body)
		}
	}
	if _, snap := e.get("/api/v1/snapshot"); len(snap["tables"].(M)["views"].([]any)) != 6 {
		t.Fatal("a query changed the views")
	}
}

func TestSchemaEndpoint(t *testing.T) {
	e := newEnv(t)
	status, body := e.get("/api/v1/schema")
	if status != http.StatusOK || body["schema_version"] != float64(contract.SchemaVersion()) {
		t.Fatalf("%d %v", status, body)
	}
	var items M
	for _, tb := range body["tables"].([]any) {
		if tb.(M)["name"] == "items" {
			items = tb.(M)
		}
	}
	cols := map[string]M{}
	for _, c := range items["columns"].([]any) {
		cols[c.(M)["name"].(string)] = c.(M)
	}
	if !reflect.DeepEqual(cols["title"], M{"name": "title", "type": "TEXT", "nullable": false}) ||
		!reflect.DeepEqual(cols["date"], M{"name": "date", "type": "TEXT", "nullable": true}) || len(cols) != 13 {
		t.Fatalf("items columns %v", cols)
	}
	enums := body["enums"].(M)
	for _, name := range []string{"status", "color", "group_by", "sort"} {
		var got []string
		for _, v := range enums[name].([]any) {
			got = append(got, v.(string))
		}
		if !slices.Equal(got, contract.Enum(name)) {
			t.Errorf("enum %s: %v", name, got)
		}
	}
}

func TestStaticAssets(t *testing.T) {
	assets := fstest.MapFS{
		"index.html":           {Data: []byte("<!doctype html><title>app</title>")},
		"assets/app-3f2a1b.js": {Data: []byte("console.log(1)")},
		"sw.js":                {Data: []byte("self.x = 1")},
		"manifest.webmanifest": {Data: []byte(`{"name":"LocalAction"}`)},
	}
	e := newEnv(t, withAssets(assets))
	get := func(path string) (*http.Response, string) {
		t.Helper()
		resp, err := http.Get(e.url + path)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		b, _ := io.ReadAll(resp.Body)
		return resp, string(b)
	}
	for _, c := range []struct {
		path, body, cache, ctype string
	}{
		{"/", "<!doctype html><title>app</title>", "no-cache", "text/html; charset=utf-8"},
		{"/index.html", "<!doctype html><title>app</title>", "no-cache", "text/html; charset=utf-8"},
		{"/areas/abc", "<!doctype html><title>app</title>", "no-cache", "text/html; charset=utf-8"},
		{"/assets/app-3f2a1b.js", "console.log(1)", "public, max-age=31536000, immutable", "text/javascript; charset=utf-8"},
		{"/sw.js", "self.x = 1", "no-cache", "text/javascript; charset=utf-8"},
		{"/manifest.webmanifest", `{"name":"LocalAction"}`, "no-cache", "application/manifest+json"},
	} {
		resp, body := get(c.path)
		if resp.StatusCode != http.StatusOK || body != c.body || resp.Header.Get("Cache-Control") != c.cache ||
			resp.Header.Get("Content-Type") != c.ctype {
			t.Errorf("%s: %d %q cache %q type %q", c.path, resp.StatusCode, body,
				resp.Header.Get("Cache-Control"), resp.Header.Get("Content-Type"))
		}
	}
	if status, body := e.get("/api/v1/missing"); status != http.StatusNotFound || errorCode(t, body) != "not_found" {
		t.Errorf("API paths never fall back to index.html: %d %v", status, body)
	}

	bare := newEnv(t)
	resp, body := func() (*http.Response, string) {
		resp, err := http.Get(bare.url + "/")
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		b, _ := io.ReadAll(resp.Body)
		return resp, string(b)
	}()
	if resp.StatusCode != http.StatusOK || !strings.Contains(body, "Web assets not built") {
		t.Errorf("no assets: %d %q", resp.StatusCode, body)
	}
}

func TestHubDropsSlowSubscriber(t *testing.T) {
	h := newHub(2)
	slow, fast := h.subscribe(), h.subscribe()
	for i := int64(1); i <= 3; i++ {
		h.publish(event{seq: i})
		<-fast.ch
	}
	var got []int64
	for ev := range slow.ch { // closed once it overflowed
		got = append(got, ev.seq)
	}
	if !slices.Equal(got, []int64{1, 2}) {
		t.Fatalf("slow subscriber got %v before being dropped", got)
	}
	h.publish(event{seq: 4})
	if ev := <-fast.ch; ev.seq != 4 {
		t.Fatalf("fast subscriber got %v", ev)
	}
	h.unsubscribe(slow) // already dropped: no double close
	h.unsubscribe(fast)
	if _, open := <-fast.ch; open {
		t.Fatal("unsubscribe left the channel open")
	}
}
