// Package server is the HTTP API of contract §5 plus the embedded web client.
package server

import (
	"crypto/subtle"
	"encoding/json"
	"io/fs"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/nibblebot/localaction/internal/command"
	"github.com/nibblebot/localaction/internal/contract"
	"github.com/nibblebot/localaction/internal/store"
)

// Config configures a Server. Store and Token are required.
type Config struct {
	Store *store.Store
	Token string
	// Assets is the built web client; without an index.html the server answers non-API paths
	// with a short "web assets not built" page.
	Assets fs.FS
	// Now stamps applied commands; defaults to time.Now.
	Now func() time.Time
	// PingInterval spaces `: ping` comments on idle change streams; defaults to 15 s.
	PingInterval time.Duration
	// SubscriberBuffer is how many changes a stream may fall behind before it is dropped;
	// defaults to 1024.
	SubscriberBuffer int
	// Logger receives internal errors; defaults to slog.Default().
	Logger *slog.Logger
}

// Server serves the API and the web client.
type Server struct {
	store   *store.Store
	engine  *command.Engine
	hub     *hub
	now     func() time.Time
	token   []byte
	assets  fs.FS
	built   bool
	ping    time.Duration
	log     *slog.Logger
	mux     *http.ServeMux
	done    chan struct{}
	closing sync.Once
}

// New returns a Server for cfg.
func New(cfg Config) *Server {
	s := &Server{
		store:  cfg.Store,
		token:  []byte(cfg.Token),
		assets: cfg.Assets,
		now:    cfg.Now,
		ping:   cfg.PingInterval,
		log:    cfg.Logger,
		mux:    http.NewServeMux(),
		done:   make(chan struct{}),
	}
	if s.now == nil {
		s.now = time.Now
	}
	if s.ping <= 0 {
		s.ping = 15 * time.Second
	}
	if s.log == nil {
		s.log = slog.Default()
	}
	buffer := cfg.SubscriberBuffer
	if buffer <= 0 {
		buffer = 1024
	}
	s.hub = newHub(buffer)
	s.engine = command.NewEngine(cfg.Store, s.now, func(c store.Change) {
		data, err := json.Marshal(c)
		if err != nil {
			s.log.Error("encode change", "seq", c.Seq, "err", err)
			return
		}
		s.hub.publish(event{seq: c.Seq, data: data})
	})
	if s.assets != nil {
		if f, err := s.assets.Open("index.html"); err == nil {
			f.Close()
			s.built = true
		}
	}

	s.mux.HandleFunc("GET /api/v1/health", s.health)
	s.mux.Handle("GET /api/v1/snapshot", s.auth(s.snapshot))
	s.mux.Handle("POST /api/v1/push", s.auth(s.push))
	s.mux.Handle("GET /api/v1/changes", s.auth(s.changes))
	s.mux.Handle("POST /api/v1/query", s.auth(s.query))
	s.mux.Handle("GET /api/v1/schema", s.auth(s.schema))
	s.mux.Handle("GET /api/v1/export", s.auth(s.export))
	s.mux.Handle("/api/", s.auth(func(w http.ResponseWriter, r *http.Request) {
		writeError(w, http.StatusNotFound, contract.ErrNotFound, "no route for "+r.Method+" "+r.URL.Path)
	}))
	s.mux.HandleFunc("/", s.static)
	return s
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) { s.mux.ServeHTTP(w, r) }

// Close ends every open change stream. Call it when shutting down (http.Server.RegisterOnShutdown),
// since streams otherwise never finish.
func (s *Server) Close() { s.closing.Do(func() { close(s.done) }) }

// auth requires `Authorization: Bearer <token>`, compared in constant time.
func (s *Server) auth(next http.HandlerFunc) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		scheme, token, ok := strings.Cut(r.Header.Get("Authorization"), " ")
		if !ok || !strings.EqualFold(scheme, "Bearer") ||
			subtle.ConstantTimeCompare([]byte(token), s.token) != 1 {
			w.Header().Set("WWW-Authenticate", `Bearer realm="localaction"`)
			writeError(w, http.StatusUnauthorized, contract.ErrUnauthorized, "missing or invalid bearer token")
			return
		}
		next(w, r)
	})
}

type apiError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	h := w.Header()
	h.Set("Content-Type", "application/json")
	h.Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, code, message string) {
	writeJSON(w, status, map[string]apiError{"error": {Code: code, Message: message}})
}

func (s *Server) internalError(w http.ResponseWriter, r *http.Request, err error) {
	s.log.Error("request failed", "method", r.Method, "path", r.URL.Path, "err", err)
	writeError(w, http.StatusInternalServerError, contract.ErrInternal, "internal error")
}
