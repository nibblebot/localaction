package server

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"io/fs"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/nibblebot/localaction/internal/store"
)

type M = map[string]any

const testToken = "test-token"

type env struct {
	t     *testing.T
	store *store.Store
	srv   *Server
	http  *httptest.Server
	url   string
}

type option func(*Config)

func withAssets(fsys fs.FS) option    { return func(c *Config) { c.Assets = fsys } }
func withPing(d time.Duration) option { return func(c *Config) { c.PingInterval = d } }

// steppingClock returns a clock that advances one millisecond per call, safe for concurrent use.
func steppingClock() func() time.Time {
	var mu sync.Mutex
	t := time.Date(2026, 12, 6, 9, 30, 0, 0, time.UTC)
	return func() time.Time {
		mu.Lock()
		defer mu.Unlock()
		t = t.Add(time.Millisecond)
		return t
	}
}

func newEnv(t *testing.T, opts ...option) *env {
	t.Helper()
	cfg := Config{Token: testToken, Now: steppingClock(), Logger: slog.New(slog.DiscardHandler)}
	for _, o := range opts {
		o(&cfg)
	}
	if cfg.Store == nil {
		s, err := store.Open(context.Background(), filepath.Join(t.TempDir(), "test.sqlite"))
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { s.Close() })
		cfg.Store = s
	}
	srv := New(cfg)
	ts := httptest.NewServer(srv)
	t.Cleanup(ts.Close)
	t.Cleanup(srv.Close) // runs first: ends open streams so ts.Close does not wait on them
	return &env{t: t, store: cfg.Store, srv: srv, http: ts, url: ts.URL}
}

// do sends a request with the test token (unless token is "-") and decodes a JSON response.
func (e *env) do(method, path string, body any, token string) (int, M) {
	e.t.Helper()
	var rd io.Reader
	switch b := body.(type) {
	case nil:
	case string:
		rd = strings.NewReader(b)
	case []byte:
		rd = bytes.NewReader(b)
	default:
		data, err := json.Marshal(b)
		if err != nil {
			e.t.Fatal(err)
		}
		rd = bytes.NewReader(data)
	}
	req, err := http.NewRequest(method, e.url+path, rd)
	if err != nil {
		e.t.Fatal(err)
	}
	if token != "-" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		e.t.Fatal(err)
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	if err != nil {
		e.t.Fatal(err)
	}
	var out M
	if len(data) > 0 && strings.HasPrefix(resp.Header.Get("Content-Type"), "application/json") {
		if err := json.Unmarshal(data, &out); err != nil {
			e.t.Fatalf("%s %s: invalid JSON %q", method, path, data)
		}
	}
	return resp.StatusCode, out
}

func (e *env) get(path string) (int, M) { return e.do("GET", path, nil, testToken) }

func (e *env) push(clientID string, cmds ...M) []M {
	e.t.Helper()
	status, body := e.do("POST", "/api/v1/push",
		M{"client_id": clientID, "schema_version": 1, "commands": cmds}, testToken)
	if status != http.StatusOK {
		e.t.Fatalf("push: %d %v", status, body)
	}
	var out []M
	for _, r := range body["results"].([]any) {
		out = append(out, r.(M))
	}
	return out
}

// errorCode checks the §5 error shape and returns its code.
func errorCode(t *testing.T, body M) string {
	t.Helper()
	e, ok := body["error"].(M)
	if !ok || len(body) != 1 || len(e) != 2 || e["message"] == "" {
		t.Fatalf("error body %v does not match {error: {code, message}}", body)
	}
	return e["code"].(string)
}

func areaPut(seq int, id string) M {
	return M{"client_seq": seq, "op": "put", "table": "areas", "id": id, "values": M{"name": id}}
}

type sseEvent struct {
	name, id, data string
}

type stream struct {
	t      *testing.T
	resp   *http.Response
	events chan sseEvent
	cancel context.CancelFunc
}

// openStream reads the change feed the way the browser does: a streamed fetch with a bearer
// header. Comment lines arrive as events named ":".
func (e *env) openStream(after int64) *stream {
	e.t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	req, err := http.NewRequestWithContext(ctx, "GET",
		e.url+"/api/v1/changes?after="+strconv.FormatInt(after, 10), nil)
	if err != nil {
		e.t.Fatal(err)
	}
	req.Header.Set("Accept", "text/event-stream")
	req.Header.Set("Authorization", "Bearer "+testToken)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		e.t.Fatal(err)
	}
	if resp.StatusCode != http.StatusOK || resp.Header.Get("Content-Type") != "text/event-stream" {
		e.t.Fatalf("stream: %d %s", resp.StatusCode, resp.Header.Get("Content-Type"))
	}
	s := &stream{t: e.t, resp: resp, events: make(chan sseEvent, 4096), cancel: cancel}
	e.t.Cleanup(s.close)
	go s.read()
	return s
}

func (s *stream) read() {
	defer close(s.events)
	r := bufio.NewReader(s.resp.Body)
	var ev sseEvent
	for {
		line, err := r.ReadString('\n')
		if err != nil {
			return
		}
		line = strings.TrimSuffix(line, "\n")
		switch {
		case line == "":
			if ev.name != "" {
				s.events <- ev
			}
			ev = sseEvent{}
		case strings.HasPrefix(line, ":"):
			s.events <- sseEvent{name: ":", data: strings.TrimSpace(line[1:])}
		default:
			field, value, _ := strings.Cut(line, ": ")
			switch field {
			case "event":
				ev.name = value
			case "id":
				ev.id = value
			case "data":
				ev.data = value
			}
		}
	}
}

func (s *stream) close() {
	s.cancel()
	s.resp.Body.Close()
}

// next returns the next event; ok is false when the stream ended.
func (s *stream) next(timeout time.Duration) (sseEvent, bool) {
	s.t.Helper()
	select {
	case ev, ok := <-s.events:
		return ev, ok
	case <-time.After(timeout):
		s.t.Fatalf("no event within %v", timeout)
		return sseEvent{}, false
	}
}

// nextNamed skips pings and returns the next event.
func (s *stream) nextEvent() (sseEvent, bool) {
	s.t.Helper()
	for {
		ev, ok := s.next(5 * time.Second)
		if !ok || ev.name != ":" {
			return ev, ok
		}
	}
}

func decode(t *testing.T, data string) M {
	t.Helper()
	var m M
	if err := json.Unmarshal([]byte(data), &m); err != nil {
		t.Fatalf("event data %q: %v", data, err)
	}
	return m
}
