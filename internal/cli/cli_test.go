package cli

import (
	"bufio"
	"bytes"
	"context"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"
)

func envFrom(vars map[string]string, stdout, stderr io.Writer) *Env {
	return &Env{Stdin: strings.NewReader(""), Stdout: stdout, Stderr: stderr,
		Getenv: func(k string) string { return vars[k] }}
}

var (
	listeningLine = regexp.MustCompile(`^listening (http://127\.0\.0\.1:(\d+)/)$`)
	openLine      = regexp.MustCompile(`^open (http://127\.0\.0\.1:\d+/)#token=(\S+)$`)
)

type running struct {
	base, token string
	exit        chan int
	stop        context.CancelFunc
}

// startServe runs `serve` on a free port and parses its first two stdout lines, as test harnesses
// do to find the server.
func startServe(t *testing.T, vars map[string]string, args ...string) *running {
	t.Helper()
	ctx, stop := context.WithCancel(context.Background())
	pr, pw := io.Pipe()
	var stderr bytes.Buffer
	exit, done := make(chan int, 1), make(chan struct{})
	go func() {
		defer close(done)
		exit <- Run(ctx, append([]string{"serve", "--addr", "127.0.0.1:0"}, args...), envFrom(vars, pw, &stderr))
		pw.Close()
	}()
	t.Cleanup(func() {
		stop()
		<-done
	})
	lines := bufio.NewScanner(pr)
	if !lines.Scan() {
		t.Fatalf("no stdout; stderr: %s", stderr.String())
	}
	m := listeningLine.FindStringSubmatch(lines.Text())
	if m == nil || m[2] == "0" {
		t.Fatalf("first line %q, want `listening http://127.0.0.1:<port>/`", lines.Text())
	}
	if !lines.Scan() {
		t.Fatal("no open line")
	}
	o := openLine.FindStringSubmatch(lines.Text())
	if o == nil || o[1] != m[1] {
		t.Fatalf("second line %q", lines.Text())
	}
	go io.Copy(io.Discard, pr)
	return &running{base: m[1], token: o[2], exit: exit, stop: stop}
}

func (r *running) status(t *testing.T, path, token string) int {
	t.Helper()
	req, _ := http.NewRequest("GET", r.base+path, nil)
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	return resp.StatusCode
}

func TestServeCreatesTokenFileAndShutsDown(t *testing.T) {
	dir := t.TempDir()
	db := filepath.Join(dir, "data", "test.sqlite")
	r := startServe(t, nil, "--db", db)
	if !regexp.MustCompile(`^[0-9a-f]{64}$`).MatchString(r.token) {
		t.Fatalf("generated token %q, want 32 random bytes in hex", r.token)
	}
	info, err := os.Stat(filepath.Join(dir, "data", "token"))
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("token file next to the db: %v %v", info, err)
	}
	if got, _ := os.ReadFile(filepath.Join(dir, "data", "token")); strings.TrimSpace(string(got)) != r.token {
		t.Fatalf("token file holds %q", got)
	}
	if r.status(t, "api/v1/health", "") != http.StatusOK || r.status(t, "api/v1/snapshot", r.token) != http.StatusOK ||
		r.status(t, "api/v1/snapshot", "") != http.StatusUnauthorized {
		t.Fatal("served API does not match the printed token")
	}
	if _, err := os.Stat(db); err != nil {
		t.Fatalf("database not created at --db: %v", err)
	}

	r.stop()
	select {
	case code := <-r.exit:
		if code != 0 {
			t.Fatalf("exit %d after shutdown", code)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("serve did not shut down")
	}

	// A restart reuses the token file.
	again := startServe(t, nil, "--db", db)
	if again.token != r.token {
		t.Fatalf("restart token %q, want %q", again.token, r.token)
	}
}

func TestServeTokenPrecedence(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "token"), []byte("from-file\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	db := filepath.Join(dir, "db.sqlite")
	if r := startServe(t, nil, "--db", db); r.token != "from-file" {
		t.Errorf("token file: %q", r.token)
	}
	env := map[string]string{"LOCALACTION_TOKEN": "from-env"}
	if r := startServe(t, env, "--db", db); r.token != "from-env" {
		t.Errorf("env over file: %q", r.token)
	}
	if r := startServe(t, env, "--db", db, "--token", "from-flag"); r.token != "from-flag" {
		t.Errorf("flag over env: %q", r.token)
	}
}

func TestDataDir(t *testing.T) {
	for _, c := range []struct {
		vars map[string]string
		want string
	}{
		{map[string]string{"XDG_DATA_HOME": "/x/data", "HOME": "/home/u"}, "/x/data/localaction"},
		{map[string]string{"XDG_DATA_HOME": "relative", "HOME": "/home/u"}, "/home/u/.local/share/localaction"},
		{map[string]string{"HOME": "/home/u"}, "/home/u/.local/share/localaction"},
	} {
		got, err := DataDir(func(k string) string { return c.vars[k] })
		if err != nil || got != c.want {
			t.Errorf("%v: %q %v, want %q", c.vars, got, err, c.want)
		}
	}
	if _, err := DataDir(func(string) string { return "" }); err == nil {
		t.Error("no HOME and no XDG_DATA_HOME: want an error")
	}
}

func TestDispatch(t *testing.T) {
	for _, c := range []struct {
		args   []string
		code   int
		stdout string
		stderr string
	}{
		{nil, 2, "", "usage: localaction"},
		{[]string{"frobnicate"}, 2, "", `unknown verb "frobnicate"`},
		{[]string{"version"}, 0, "localaction ", ""},
		{[]string{"version", "x"}, 2, "", "no arguments"},
		{[]string{"serve", "extra"}, 2, "", "no arguments"},
		{[]string{"serve", "--bogus"}, 2, "", "flag provided but not defined"},
	} {
		var out, errOut bytes.Buffer
		code := Run(context.Background(), c.args, envFrom(nil, &out, &errOut))
		if code != c.code || !strings.HasPrefix(out.String(), c.stdout) || !strings.Contains(errOut.String(), c.stderr) {
			t.Errorf("%v: exit %d stdout %q stderr %q", c.args, code, out.String(), errOut.String())
		}
	}
}
