package cli

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/nibblebot/localaction/internal/contract"
)

// binary is the localaction binary built once for the package's end-to-end tests.
var binary string

func TestMain(m *testing.M) {
	dir, err := os.MkdirTemp("", "localaction-cli-test-")
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	binary = filepath.Join(dir, "localaction")
	build := exec.Command("go", "build", "-tags", "noassets", "-o", binary, "../../cmd/localaction")
	if out, err := build.CombinedOutput(); err != nil {
		fmt.Fprintf(os.Stderr, "build localaction: %v\n%s", err, out)
		os.RemoveAll(dir)
		os.Exit(1)
	}
	code := m.Run()
	os.RemoveAll(dir)
	os.Exit(code)
}

// isolatedEnv is the process environment for subprocesses: no LOCALACTION_* variables, and a
// throwaway HOME and XDG_DATA_HOME so nothing reads or writes the user's data directory.
func isolatedEnv(home string, extra ...string) []string {
	var env []string
	for _, kv := range os.Environ() {
		name, _, _ := strings.Cut(kv, "=")
		if strings.HasPrefix(name, "LOCALACTION_") || name == "HOME" || name == "XDG_DATA_HOME" {
			continue
		}
		env = append(env, kv)
	}
	return append(env, append([]string{"HOME=" + home, "XDG_DATA_HOME=" + filepath.Join(home, "xdg")}, extra...)...)
}

// lockedBuffer collects a subprocess's stderr for failure messages.
type lockedBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *lockedBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *lockedBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

// testServer is a `localaction serve` subprocess on a free port with a throwaway database.
type testServer struct {
	base, token, db, home string
}

func randomToken(t *testing.T) string {
	t.Helper()
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		t.Fatal(err)
	}
	return hex.EncodeToString(b[:])
}

func startServer(t *testing.T) *testServer {
	t.Helper()
	dir := t.TempDir()
	s := &testServer{token: randomToken(t), db: filepath.Join(dir, "db.sqlite"), home: filepath.Join(dir, "home")}
	cmd := exec.Command(binary, "serve", "--addr", "127.0.0.1:0", "--db", s.db, "--token", s.token)
	cmd.Env = isolatedEnv(s.home)
	stderr := &lockedBuffer{}
	cmd.Stderr = stderr
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	exited := make(chan struct{})
	go func() {
		cmd.Wait()
		close(exited)
	}()
	t.Cleanup(func() {
		// Stop only the server this test started.
		cmd.Process.Signal(os.Interrupt)
		select {
		case <-exited:
		case <-time.After(10 * time.Second):
			cmd.Process.Kill()
			<-exited
		}
	})
	first := make(chan string, 1)
	go func() {
		lines := bufio.NewScanner(stdout)
		if lines.Scan() {
			first <- lines.Text()
		}
		close(first)
		io.Copy(io.Discard, stdout)
	}()
	select {
	case line := <-first:
		base, ok := strings.CutPrefix(line, "listening ")
		if !ok {
			t.Fatalf("first stdout line %q; stderr: %s", line, stderr)
		}
		s.base = base
	case <-time.After(30 * time.Second):
		t.Fatalf("server did not start; stderr: %s", stderr)
	}
	return s
}

// res is one finished CLI invocation.
type res struct {
	args           []string
	code           int
	stdout, stderr string
}

func (r res) String() string {
	return fmt.Sprintf("localaction %s\nexit %d\nstdout: %s\nstderr: %s", strings.Join(r.args, " "), r.code, r.stdout, r.stderr)
}

// cliIn runs the binary with stdin and the given environment additions.
func cliIn(t *testing.T, home, stdin string, env []string, args ...string) res {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, binary, args...)
	cmd.Env = isolatedEnv(home, env...)
	cmd.Stdin = strings.NewReader(stdin)
	var stdout, stderr bytes.Buffer
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	err := cmd.Run()
	r := res{args: args, stdout: stdout.String(), stderr: stderr.String()}
	if ee, ok := err.(*exec.ExitError); ok {
		r.code = ee.ExitCode()
	} else if err != nil {
		t.Fatalf("run %v: %v", args, err)
	}
	return r
}

// env is the client environment pointing at s.
func (s *testServer) env() []string {
	return []string{"LOCALACTION_SERVER=" + s.base, "LOCALACTION_TOKEN=" + s.token}
}

// push sends commands straight to the API, for setups the CLI cannot express.
func (s *testServer) push(t *testing.T, commands ...map[string]any) {
	t.Helper()
	body, _ := json.Marshal(map[string]any{"client_id": "test-setup", "schema_version": contract.SchemaVersion(), "commands": commands})
	req, _ := http.NewRequest("POST", s.base+"api/v1/push", bytes.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+s.token)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != 200 || bytes.Contains(data, []byte(`"rejected"`)) {
		t.Fatalf("push: %d %s", resp.StatusCode, data)
	}
}

// snapshot returns the raw snapshot body.
func (s *testServer) snapshot(t *testing.T) []byte {
	t.Helper()
	req, _ := http.NewRequest("GET", s.base+"api/v1/snapshot", nil)
	req.Header.Set("Authorization", "Bearer "+s.token)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	if err != nil || resp.StatusCode != 200 {
		t.Fatalf("snapshot: %d %v", resp.StatusCode, err)
	}
	return data
}

// closedPortURL returns a URL on which nothing listens: a port the OS just handed out and freed.
func closedPortURL(t *testing.T) string {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := ln.Addr().String()
	ln.Close()
	return "http://" + addr + "/"
}

type M = map[string]any

// result is one entry of a write's JSON output.
type result struct {
	ID        string `json:"id"`
	Seq       int64  `json:"seq"`
	Duplicate bool   `json:"duplicate"`
	Row       M      `json:"row"`
	Conflicts []M    `json:"conflicts"`
}

type writeDoc struct {
	OK      *bool    `json:"ok"`
	Results []result `json:"results"`
}

func decodeStrict(t *testing.T, r res, data string, v any) {
	t.Helper()
	dec := json.NewDecoder(strings.NewReader(data))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		t.Fatalf("decode %q: %v\n%s", data, err, r)
	}
	if strings.Count(strings.TrimSpace(data), "\n") != 0 {
		t.Fatalf("want one JSON document on one line\n%s", r)
	}
}

// errorCode decodes `{"error": {"code", "message"}}` from stderr.
func errorCode(t *testing.T, r res) string {
	t.Helper()
	var e struct {
		Error struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
	}
	decodeStrict(t, r, r.stderr, &e)
	if e.Error.Code == "" || e.Error.Message == "" {
		t.Fatalf("error without code or message\n%s", r)
	}
	return e.Error.Code
}

// sv is a JSON string value, "" for anything else.
func sv(v any) string {
	str, _ := v.(string)
	return str
}

func today(days int) string { return time.Now().AddDate(0, 0, days).Format(time.DateOnly) }
