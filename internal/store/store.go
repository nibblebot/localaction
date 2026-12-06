// Package store owns the SQLite database: connections, embedded migrations with their rename
// aliases, schema introspection, the change log, snapshots, and the read-only query connection.
// Every write goes through Write, which serializes writers on one connection.
package store

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"net/url"
	"path/filepath"
	"sync"

	_ "modernc.org/sqlite" // registers the "sqlite" driver
)

// Store is an open database. It is safe for concurrent use.
type Store struct {
	w *sql.DB // the single writer connection
	r *sql.DB // read-only pool for snapshots and the change log
	q *sql.DB // read-only pool with an authorizer for user queries

	mu sync.Mutex // serializes Write

	serverID   string
	version    int
	migrations []Migration
	schema     *Schema
}

const busyTimeoutMS = "5000"

// dsn builds a SQLite URI for path. Every connection enforces foreign keys and waits on locks.
func dsn(path string, params url.Values) string {
	params.Add("_pragma", "foreign_keys(1)")
	params.Add("_pragma", "busy_timeout("+busyTimeoutMS+")")
	u := url.URL{Path: path}
	return "file:" + u.EscapedPath() + "?" + params.Encode()
}

// Open opens (creating if needed) the database at path and applies the embedded migrations.
func Open(ctx context.Context, path string) (*Store, error) {
	return OpenMigrations(ctx, path, Migrations())
}

// OpenMigrations is Open with an explicit migration set; tests use it to exercise migrations and
// rename aliases beyond the shipped schema.
func OpenMigrations(ctx context.Context, path string, migrations fs.FS) (*Store, error) {
	ms, err := LoadMigrations(migrations)
	if err != nil {
		return nil, err
	}
	abs, err := filepath.Abs(path)
	if err != nil {
		return nil, err
	}
	s := &Store{migrations: ms, version: len(ms)}
	ok := false
	defer func() {
		if !ok {
			s.Close()
		}
	}()

	s.w, err = sql.Open("sqlite", dsn(abs, url.Values{
		"_pragma": {"journal_mode(WAL)", "synchronous(NORMAL)"},
		"_txlock": {"immediate"},
	}))
	if err != nil {
		return nil, err
	}
	s.w.SetMaxOpenConns(1)
	s.w.SetMaxIdleConns(1)
	s.w.SetConnMaxLifetime(0)
	s.w.SetConnMaxIdleTime(0)
	if err := migrate(ctx, s.w, ms); err != nil {
		return nil, err
	}
	if s.serverID, err = ensureServerID(ctx, s.w); err != nil {
		return nil, err
	}
	if s.schema, err = loadSchema(ctx, s.w, s.version); err != nil {
		return nil, err
	}

	// Readers open after the writer has switched the file to WAL, so mode=ro can map the
	// shared-memory index.
	s.r, err = sql.Open("sqlite", dsn(abs, url.Values{"mode": {"ro"}, "_query_only": {"1"}}))
	if err != nil {
		return nil, err
	}
	if err := s.r.PingContext(ctx); err != nil {
		return nil, fmt.Errorf("open read-only connection: %w", err)
	}
	if s.q, err = openQueryPool(ctx, abs); err != nil {
		return nil, err
	}
	ok = true
	return s, nil
}

// Close closes every connection.
func (s *Store) Close() error {
	var errs []error
	for _, db := range []*sql.DB{s.q, s.r, s.w} {
		if db != nil {
			errs = append(errs, db.Close())
		}
	}
	return errors.Join(errs...)
}

// ServerID is the random id written to meta on first start; it changes when the database is
// replaced, which tells clients their cursor is meaningless.
func (s *Store) ServerID() string { return s.serverID }

// Version is the schema version: the number of the newest applied migration.
func (s *Store) Version() int { return s.version }

// Schema is the introspected current schema.
func (s *Store) Schema() *Schema { return s.schema }

// Write runs fn in one IMMEDIATE transaction on the writer connection, serialized with every
// other Write. After a successful commit it calls committed (if non-nil) while still holding the
// writer lock, so callbacks run in commit order.
func (s *Store) Write(ctx context.Context, fn func(tx *sql.Tx) error, committed func()) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	tx, err := s.w.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := fn(tx); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	if committed != nil {
		committed()
	}
	return nil
}

// read runs fn in one read transaction on the read-only pool, so every query sees one snapshot.
func (s *Store) read(ctx context.Context, fn func(tx *sql.Tx) error) error {
	tx, err := s.r.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return err
	}
	defer tx.Rollback()
	return fn(tx)
}

func ensureServerID(ctx context.Context, db *sql.DB) (string, error) {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", err
	}
	if _, err := db.ExecContext(ctx,
		`INSERT INTO meta (key, value) VALUES ('server_id', ?) ON CONFLICT (key) DO NOTHING`,
		hex.EncodeToString(b[:])); err != nil {
		return "", fmt.Errorf("write server_id: %w", err)
	}
	var id string
	err := db.QueryRowContext(ctx, `SELECT value FROM meta WHERE key = 'server_id'`).Scan(&id)
	return id, err
}
