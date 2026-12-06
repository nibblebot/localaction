package cli

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/nibblebot/localaction/internal/apiclient"
)

// defaultServer is the client's server without --server or LOCALACTION_SERVER.
const defaultServer = "http://" + DefaultAddr

// call is one client verb invocation.
type call struct {
	ctx   context.Context
	env   *Env
	cmd   *command
	p     *parsed
	args  []string // positionals after the verb form
	json  bool
	api   *apiclient.Client
	stdin bool // stdin already consumed
}

// client returns the API client for --server/--token (or their environment variables, or the
// defaults).
func (c *call) client() (*apiclient.Client, error) {
	if c.api != nil {
		return c.api, nil
	}
	server := c.p.get("server")
	if server == "" {
		server = c.env.Getenv("LOCALACTION_SERVER")
	}
	if server == "" {
		server = defaultServer
	}
	api, err := apiclient.New(server, c.token())
	if err != nil {
		return nil, usageErr("%v", err)
	}
	c.api = api
	return api, nil
}

// token is --token, else LOCALACTION_TOKEN, else the token file in the default data directory
// (contract §6). The CLI never creates the file; without a token the server answers 401.
func (c *call) token() string {
	if c.p.has("token") {
		return c.p.get("token")
	}
	if t := c.env.Getenv("LOCALACTION_TOKEN"); t != "" {
		return t
	}
	dir, err := DataDir(c.env.Getenv)
	if err != nil {
		return ""
	}
	data, err := os.ReadFile(filepath.Join(dir, "token"))
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(data))
}

// state downloads the snapshot.
func (c *call) state() (*state, error) {
	api, err := c.client()
	if err != nil {
		return nil, err
	}
	snap, err := api.Snapshot(c.ctx)
	if err != nil {
		return nil, err
	}
	return newState(snap), nil
}

// text returns a flag value, reading stdin for `-` (once per invocation).
func (c *call) text(flag string) (string, error) {
	v := c.p.get(flag)
	if v != "-" {
		return v, nil
	}
	return c.readStdin("--" + flag + " -")
}

func (c *call) readStdin(what string) (string, error) {
	if c.stdin {
		return "", usageErr("%s: stdin is already used by another argument", what)
	}
	c.stdin = true
	data, err := io.ReadAll(c.env.Stdin)
	if err != nil {
		return "", fmt.Errorf("read stdin: %w", err)
	}
	return string(data), nil
}

// emit prints v as one compact JSON document and a newline.
func (c *call) emit(v any) error {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		return err
	}
	_, err := c.env.Stdout.Write(buf.Bytes())
	return err
}

// emitRaw prints a JSON document as the server sent it.
func (c *call) emitRaw(data json.RawMessage) error {
	_, err := fmt.Fprintf(c.env.Stdout, "%s\n", bytes.TrimSpace(data))
	return err
}

func (c *call) printf(format string, args ...any) {
	fmt.Fprintf(c.env.Stdout, format, args...)
}

// argCount checks the number of positionals.
func (c *call) argCount(min, max int) error {
	n := len(c.args)
	if n >= min && (max < 0 || n <= max) {
		return nil
	}
	synopsis := strings.TrimSpace(c.cmd.path + " " + c.cmd.args)
	switch {
	case n < min:
		return usageErr("missing argument: localaction %s", synopsis)
	default:
		return usageErr("unexpected argument %q: localaction %s", c.args[max], synopsis)
	}
}
