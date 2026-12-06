package main

import (
	"crypto/subtle"
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"time"
)

const (
	maxBodyBytes    = 1 << 20
	maxBatch        = 500
	backlogPageSize = 500
	heartbeat       = 15 * time.Second
)

type api struct {
	store *Store
	token string
}

func (a *api) routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("POST /commands", a.commands)
	mux.HandleFunc("GET /changes", a.changes)
	mux.HandleFunc("GET /snapshot", a.snapshot)
	return a.auth(mux)
}

func (a *api) auth(next http.Handler) http.Handler {
	want := []byte("Bearer " + a.token)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), want) != 1 {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (a *api) commands(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ClientID string            `json:"client_id"`
		Commands []json.RawMessage `json:"commands"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxBodyBytes)).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "body must be {client_id, commands}"})
		return
	}
	if req.ClientID == "" || len(req.ClientID) > 128 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "client_id must be 1-128 bytes"})
		return
	}
	if len(req.Commands) == 0 || len(req.Commands) > maxBatch {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": fmt.Sprintf("batch must hold 1-%d commands", maxBatch)})
		return
	}
	results, err := a.store.Apply(req.ClientID, req.Commands)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"results": results})
}

// changes streams the log as SSE: backlog after the cursor, then live events. Subscribing before
// reading the backlog leaves no gap; the overlap is skipped by seq.
func (a *api) changes(w http.ResponseWriter, r *http.Request) {
	after, err := strconv.ParseInt(r.URL.Query().Get("after"), 10, 64)
	if err != nil || after < 0 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "after must be a cursor >= 0"})
		return
	}
	sub := a.store.Subscribe()
	defer a.store.Unsubscribe(sub)
	rc := http.NewResponseController(w)
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)

	last := after
	send := func(ev Event) bool {
		if ev.Seq <= last {
			return true
		}
		last = ev.Seq
		_, err := fmt.Fprintf(w, "id: %d\nevent: change\ndata: %s\n\n", ev.Seq, ev.Data)
		return err == nil
	}
	for {
		page, err := a.store.ChangesAfter(last, backlogPageSize)
		if err != nil {
			return
		}
		for _, ev := range page {
			if !send(ev) {
				return
			}
		}
		if len(page) < backlogPageSize {
			break
		}
	}
	if rc.Flush() != nil {
		return
	}

	tick := time.NewTicker(heartbeat)
	defer tick.Stop()
	for {
		select {
		case ev, ok := <-sub:
			if !ok {
				return // fell too far behind; the client resumes from its cursor
			}
			if !send(ev) {
				return
			}
		case <-tick.C:
			if _, err := fmt.Fprint(w, ": ping\n\n"); err != nil {
				return
			}
		case <-r.Context().Done():
			return
		}
		if rc.Flush() != nil {
			return
		}
	}
}

func (a *api) snapshot(w http.ResponseWriter, _ *http.Request) {
	snap, err := a.store.Snapshot()
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, snap)
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
