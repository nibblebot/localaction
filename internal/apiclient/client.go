// Package apiclient is a client of the LocalAction HTTP API (contract §5). The CLI talks to the
// server only through it.
package apiclient

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// requestTimeout bounds every request except the change stream.
const requestTimeout = 60 * time.Second

// Row is a row image keyed by column; numbers decode as json.Number.
type Row = map[string]any

// Error is an error response of the API: {"error": {"code", "message"}}.
type Error struct {
	Status  int
	Code    string
	Message string
}

func (e *Error) Error() string { return e.Message }

// UnreachableError means no HTTP exchange with the server completed.
type UnreachableError struct {
	URL string
	Err error
}

func (e *UnreachableError) Error() string {
	return fmt.Sprintf("server unreachable at %s: %v", e.URL, e.Err)
}

func (e *UnreachableError) Unwrap() error { return e.Err }

// Client calls one server with one bearer token.
type Client struct {
	base  *url.URL
	token string
	http  *http.Client
}

// New returns a client for the server at base (a URL; a bare host:port means http). The API lives
// under <base>api/v1/, so a base with a path prefix works behind a reverse proxy.
func New(base, token string) (*Client, error) {
	if !strings.Contains(base, "://") {
		base = "http://" + base
	}
	u, err := url.Parse(base)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return nil, fmt.Errorf("invalid server URL %q: want http(s)://HOST:PORT", base)
	}
	if !strings.HasSuffix(u.Path, "/") {
		u.Path += "/"
	}
	u.RawQuery, u.Fragment = "", ""
	return &Client{base: u, token: token, http: &http.Client{}}, nil
}

// Base is the server base URL, ending in a slash.
func (c *Client) Base() string { return c.base.String() }

func (c *Client) endpoint(path string, query url.Values) string {
	u := c.base.ResolveReference(&url.URL{Path: "api/v1/" + path})
	u.RawQuery = query.Encode()
	return u.String()
}

// do sends one request and returns the response body of a 2xx answer; any other status becomes
// an *Error and a transport failure an *UnreachableError.
func (c *Client) do(ctx context.Context, method, path string, query url.Values, body any) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, requestTimeout)
	defer cancel()
	var reader io.Reader
	if body != nil {
		data, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		reader = bytes.NewReader(data)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.endpoint(path, query), reader)
	if err != nil {
		return nil, err
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := c.send(req, "application/json")
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, &UnreachableError{URL: c.Base(), Err: err}
	}
	if resp.StatusCode/100 != 2 {
		return nil, responseError(resp.StatusCode, data)
	}
	return data, nil
}

// send performs req with the bearer token; accept selects the change feed's form.
func (c *Client) send(req *http.Request, accept string) (*http.Response, error) {
	req.Header.Set("Accept", accept)
	if c.token != "" {
		req.Header.Set("Authorization", "Bearer "+c.token)
	}
	resp, err := c.http.Do(req)
	if err != nil {
		if ctxErr := req.Context().Err(); errors.Is(ctxErr, context.Canceled) {
			return nil, ctxErr
		}
		return nil, &UnreachableError{URL: c.Base(), Err: err}
	}
	return resp, nil
}

// responseError decodes an error body; a body that is not the API's error shape (a proxy page)
// is classified by status, a gateway failure meaning the server behind it is unreachable.
func responseError(status int, body []byte) error {
	var e struct {
		Error *struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
	}
	if json.Unmarshal(body, &e) == nil && e.Error != nil && e.Error.Code != "" {
		return &Error{Status: status, Code: e.Error.Code, Message: e.Error.Message}
	}
	text := fmt.Sprintf("HTTP %d %s", status, http.StatusText(status))
	switch status {
	case http.StatusBadGateway, http.StatusServiceUnavailable, http.StatusGatewayTimeout:
		return &UnreachableError{Err: errors.New(text)}
	case http.StatusUnauthorized:
		return &Error{Status: status, Code: "unauthorized", Message: text}
	case http.StatusBadRequest:
		return &Error{Status: status, Code: "bad_request", Message: text}
	case http.StatusNotFound:
		return &Error{Status: status, Code: "not_found", Message: text}
	}
	return &Error{Status: status, Code: "internal", Message: text}
}

// decode unmarshals JSON keeping numbers as json.Number, so integers survive exactly.
func decode(data []byte, v any) error {
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.UseNumber()
	if err := dec.Decode(v); err != nil {
		return fmt.Errorf("unexpected response from server: %w", err)
	}
	return nil
}

// Snapshot is every synced row plus the cursor (contract §5).
type Snapshot struct {
	ServerID      string           `json:"server_id"`
	SchemaVersion int              `json:"schema_version"`
	Cursor        int64            `json:"cursor"`
	Tables        map[string][]Row `json:"tables"`
}

// Snapshot downloads every synced row, deleted rows included.
func (c *Client) Snapshot(ctx context.Context) (*Snapshot, error) {
	data, err := c.do(ctx, http.MethodGet, "snapshot", nil, nil)
	if err != nil {
		return nil, err
	}
	var s Snapshot
	return &s, decode(data, &s)
}

// RowChange is one after-image inside a change.
type RowChange struct {
	Table string `json:"table"`
	ID    string `json:"id"`
	Row   Row    `json:"row"`
}

// Change is one change-log entry (contract §4).
type Change struct {
	Seq       int64          `json:"seq"`
	ClientID  string         `json:"client_id"`
	ClientSeq int64          `json:"client_seq"`
	CreatedAt string         `json:"created_at"`
	Command   map[string]any `json:"command"`
	Rows      []RowChange    `json:"rows"`
}

// ParseChange decodes a change object.
func ParseChange(data []byte) (*Change, error) {
	var ch Change
	return &ch, decode(data, &ch)
}

// Reject is a hard reject of one command.
type Reject struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

// PushResult is the outcome of one pushed command.
type PushResult struct {
	ClientSeq int64   `json:"client_seq"`
	Status    string  `json:"status"`
	Seq       int64   `json:"seq"`
	Duplicate bool    `json:"duplicate"`
	Change    *Change `json:"change"`
	Error     *Reject `json:"error"`
}

// Push submits one batch; commands carry their client_seq.
func (c *Client) Push(ctx context.Context, clientID string, schemaVersion int, commands []map[string]any) ([]PushResult, error) {
	data, err := c.do(ctx, http.MethodPost, "push", nil, map[string]any{
		"client_id": clientID, "schema_version": schemaVersion, "commands": commands,
	})
	if err != nil {
		return nil, err
	}
	var resp struct {
		Results []PushResult `json:"results"`
	}
	if err := decode(data, &resp); err != nil {
		return nil, err
	}
	if len(resp.Results) != len(commands) {
		return nil, fmt.Errorf("server answered %d results for %d commands", len(resp.Results), len(commands))
	}
	return resp.Results, nil
}

// QueryResult is the response of a read-only query.
type QueryResult struct {
	Columns []string `json:"columns"`
	Rows    [][]any  `json:"rows"`
}

// Query runs read-only SQL. It returns the parsed result and the response as sent.
func (c *Client) Query(ctx context.Context, sql string, args []any) (*QueryResult, json.RawMessage, error) {
	if args == nil {
		args = []any{}
	}
	data, err := c.do(ctx, http.MethodPost, "query", nil, map[string]any{"sql": sql, "args": args})
	if err != nil {
		return nil, nil, err
	}
	var res QueryResult
	if err := decode(data, &res); err != nil {
		return nil, nil, err
	}
	return &res, bytes.TrimSpace(data), nil
}

// Schema returns the schema response as sent.
func (c *Client) Schema(ctx context.Context) (json.RawMessage, error) {
	data, err := c.do(ctx, http.MethodGet, "schema", nil, nil)
	return bytes.TrimSpace(data), err
}

// Export returns the export document (every synced row, the change log, the cursor) as sent.
func (c *Client) Export(ctx context.Context) (json.RawMessage, error) {
	data, err := c.do(ctx, http.MethodGet, "export", nil, nil)
	return bytes.TrimSpace(data), err
}

// ChangesPage is one JSON page of the change feed.
type ChangesPage struct {
	Changes []json.RawMessage `json:"changes"`
	Cursor  int64             `json:"cursor"`
	More    bool              `json:"more"`
}

// Changes returns up to limit changes after cursor after.
func (c *Client) Changes(ctx context.Context, after int64, limit int) (*ChangesPage, error) {
	q := url.Values{"after": {strconv.FormatInt(after, 10)}, "limit": {strconv.Itoa(limit)}}
	data, err := c.do(ctx, http.MethodGet, "changes", q, nil)
	if err != nil {
		return nil, err
	}
	var page ChangesPage
	return &page, decode(data, &page)
}

// Event is one server-sent event of the change feed.
type Event struct {
	Name string
	ID   string
	Data []byte
}

// ErrStreamIdle means the change stream delivered no bytes for the idle limit.
var ErrStreamIdle = errors.New("change stream went silent")

// Stream follows the change feed from cursor after, calling fn for each event, until the server
// closes the stream (nil), fn fails (its error), ctx ends (ctx.Err()), or no bytes arrive for
// idle (ErrStreamIdle).
func (c *Client) Stream(ctx context.Context, after int64, idle time.Duration, fn func(Event) error) error {
	ctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	q := url.Values{"after": {strconv.FormatInt(after, 10)}}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.endpoint("changes", q), nil)
	if err != nil {
		return err
	}
	resp, err := c.send(req, "text/event-stream")
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode/100 != 2 {
		data, _ := io.ReadAll(resp.Body)
		return responseError(resp.StatusCode, data)
	}
	if !strings.HasPrefix(resp.Header.Get("Content-Type"), "text/event-stream") {
		return errors.New("server did not answer with an event stream")
	}
	watchdog := time.AfterFunc(idle, func() { cancel(ErrStreamIdle) })
	defer watchdog.Stop()

	lines := bufio.NewReader(resp.Body)
	var ev Event
	var data bytes.Buffer
	for {
		line, err := lines.ReadString('\n')
		if err != nil {
			if cause := context.Cause(ctx); cause != nil {
				return cause
			}
			if errors.Is(err, io.EOF) {
				return nil
			}
			return &UnreachableError{URL: c.Base(), Err: err}
		}
		watchdog.Reset(idle)
		line = strings.TrimRight(line, "\r\n")
		field, value, _ := strings.Cut(line, ":")
		value = strings.TrimPrefix(value, " ")
		switch {
		case line == "":
			if ev.Name != "" || data.Len() > 0 {
				ev.Data = bytes.Clone(data.Bytes())
				if err := fn(ev); err != nil {
					return err
				}
			}
			ev, data = Event{}, bytes.Buffer{}
		case field == "": // comment, e.g. ": ping"
		case field == "event":
			ev.Name = value
		case field == "id":
			ev.ID = value
		case field == "data":
			if data.Len() > 0 {
				data.WriteByte('\n')
			}
			data.WriteString(value)
		}
	}
}
