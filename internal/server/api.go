package server

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/nibblebot/localaction/internal/command"
	"github.com/nibblebot/localaction/internal/contract"
	"github.com/nibblebot/localaction/internal/store"
)

const (
	maxQueryBytes   = 1 << 20
	defaultPage     = 100
	maxPage         = 1000
	backlogPageSize = 500
)

func (s *Server) health(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "schema_version": s.store.Version()})
}

func (s *Server) snapshot(w http.ResponseWriter, r *http.Request) {
	snap, err := s.store.Snapshot(r.Context())
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, snap)
}

// export stamps the document with the clock that stamps applied commands, in the same format.
func (s *Server) export(w http.ResponseWriter, r *http.Request) {
	exp, err := s.store.Export(r.Context(), s.now().UTC().Format(command.TimeLayout))
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, exp)
}

func (s *Server) schema(w http.ResponseWriter, _ *http.Request) {
	sch := s.store.Schema()
	writeJSON(w, http.StatusOK, map[string]any{
		"schema_version": sch.Version,
		"tables":         sch.Tables,
		"enums":          contract.Get().Enums,
	})
}

// readBody reads at most limit bytes; a larger body is answered with 413 and ok=false.
func readBody(w http.ResponseWriter, r *http.Request, limit int64) ([]byte, bool) {
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, limit))
	if err != nil {
		if _, tooLarge := errors.AsType[*http.MaxBytesError](err); tooLarge {
			writeError(w, http.StatusRequestEntityTooLarge, contract.ErrTooLarge,
				fmt.Sprintf("body exceeds %d bytes", limit))
		} else {
			writeError(w, http.StatusBadRequest, contract.ErrBadRequest, "could not read body")
		}
		return nil, false
	}
	return body, true
}

func (s *Server) push(w http.ResponseWriter, r *http.Request) {
	body, ok := readBody(w, r, command.MaxPushBytes)
	if !ok {
		return
	}
	b, err := command.ParseBatch(body, s.store.Version())
	if err != nil {
		writeError(w, http.StatusBadRequest, contract.ErrBadRequest, err.Error())
		return
	}
	if len(b.Commands) > command.MaxCommands {
		writeError(w, http.StatusRequestEntityTooLarge, contract.ErrTooLarge,
			fmt.Sprintf("a batch holds at most %d commands", command.MaxCommands))
		return
	}
	results, err := s.engine.Push(r.Context(), b)
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"schema_version": s.store.Version(), "results": results})
}

func (s *Server) changes(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	after, err := strconv.ParseInt(q.Get("after"), 10, 64)
	if err != nil || after < 0 {
		writeError(w, http.StatusBadRequest, contract.ErrBadRequest, "after must be a cursor >= 0")
		return
	}
	if strings.Contains(r.Header.Get("Accept"), "text/event-stream") {
		s.stream(w, r, after)
		return
	}
	limit := defaultPage
	if v := q.Get("limit"); v != "" {
		if limit, err = strconv.Atoi(v); err != nil || limit < 1 || limit > maxPage {
			writeError(w, http.StatusBadRequest, contract.ErrBadRequest,
				fmt.Sprintf("limit must be 1-%d", maxPage))
			return
		}
	}
	page, err := s.store.ChangesAfter(r.Context(), after, limit+1)
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	more := len(page) > limit
	if more {
		page = page[:limit]
	}
	cursor := after
	if len(page) > 0 {
		cursor = page[len(page)-1].Seq
	}
	writeJSON(w, http.StatusOK, map[string]any{"changes": page, "cursor": cursor, "more": more})
}

// stream serves the change feed as server-sent events: hello, then the backlog after the cursor,
// then live changes, with no gaps or repeats. It subscribes before reading the backlog, so every
// change committed after the backlog read is in the subscription; changes already sent are
// skipped by seq, and a gap (impossible unless the hub misbehaves) is filled from the log.
func (s *Server) stream(w http.ResponseWriter, r *http.Request, after int64) {
	ctx := r.Context()
	rc := http.NewResponseController(w)
	sub := s.hub.subscribe()
	defer s.hub.unsubscribe(sub)
	first, latest, err := s.store.LogBounds(ctx)
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	h := w.Header()
	h.Set("Content-Type", "text/event-stream")
	h.Set("Cache-Control", "no-store")
	h.Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)

	send := func(name string, id int64, data []byte) bool {
		var buf bytes.Buffer
		buf.WriteString("event: " + name + "\n")
		if id > 0 {
			buf.WriteString("id: " + strconv.FormatInt(id, 10) + "\n")
		}
		buf.WriteString("data: ")
		buf.Write(data)
		buf.WriteString("\n\n")
		if _, err := w.Write(buf.Bytes()); err != nil {
			return false
		}
		return rc.Flush() == nil
	}
	hello, _ := json.Marshal(map[string]any{
		"server_id": s.store.ServerID(), "schema_version": s.store.Version(), "cursor": latest,
	})
	if !send("hello", 0, hello) {
		return
	}
	switch {
	case after > latest:
		send("reset", 0, []byte(`{"reason":"cursor_ahead"}`))
		return
	case after < first-1:
		send("reset", 0, []byte(`{"reason":"cursor_expired"}`))
		return
	}

	last := after
	catchUp := func() bool {
		for {
			page, err := s.store.ChangesAfter(ctx, last, backlogPageSize)
			if err != nil {
				if ctx.Err() == nil {
					s.log.Error("read change backlog", "after", last, "err", err)
				}
				return false
			}
			for _, c := range page {
				data, err := json.Marshal(c)
				if err != nil || !send("change", c.Seq, data) {
					return false
				}
				last = c.Seq
			}
			if len(page) < backlogPageSize {
				return true
			}
		}
	}
	if !catchUp() {
		return
	}

	ticker := time.NewTicker(s.ping)
	defer ticker.Stop()
	for {
		select {
		case ev, ok := <-sub.ch:
			switch {
			case !ok:
				return // fell too far behind; the client resumes from its cursor
			case ev.seq <= last:
			case ev.seq > last+1:
				if !catchUp() {
					return
				}
			default:
				if !send("change", ev.seq, ev.data) {
					return
				}
				last = ev.seq
			}
		case <-ticker.C:
			if _, err := io.WriteString(w, ": ping\n\n"); err != nil || rc.Flush() != nil {
				return
			}
		case <-ctx.Done():
			return
		case <-s.done:
			return
		}
	}
}

func (s *Server) query(w http.ResponseWriter, r *http.Request) {
	body, ok := readBody(w, r, maxQueryBytes)
	if !ok {
		return
	}
	var req struct {
		SQL  string            `json:"sql"`
		Args []json.RawMessage `json:"args"`
	}
	dec := json.NewDecoder(bytes.NewReader(body))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, contract.ErrBadRequest, "body must be {sql, args}: "+err.Error())
		return
	}
	if strings.TrimSpace(req.SQL) == "" {
		writeError(w, http.StatusBadRequest, contract.ErrBadRequest, "sql is required")
		return
	}
	args := make([]any, len(req.Args))
	for i, raw := range req.Args {
		v, err := queryArg(raw)
		if err != nil {
			writeError(w, http.StatusBadRequest, contract.ErrBadRequest, fmt.Sprintf("args[%d] %v", i, err))
			return
		}
		args[i] = v
	}
	res, err := s.store.Query(r.Context(), req.SQL, args)
	if qe, ok := errors.AsType[*store.QueryError](err); ok {
		code := contract.ErrQuery
		if qe.ReadOnly {
			code = contract.ErrReadOnly
		}
		writeError(w, http.StatusBadRequest, code, qe.Error())
		return
	}
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

// queryArg converts a JSON scalar to an SQL argument.
func queryArg(raw json.RawMessage) (any, error) {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	var v any
	if err := dec.Decode(&v); err != nil {
		return nil, err
	}
	switch v := v.(type) {
	case nil, string, bool:
		return v, nil
	case json.Number:
		if i, err := v.Int64(); err == nil {
			return i, nil
		}
		return v.Float64()
	default:
		return nil, errors.New("must be a string, number, boolean, or null")
	}
}
