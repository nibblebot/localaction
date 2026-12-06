package store

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"fmt"
	"net/url"

	"modernc.org/sqlite"
	sqlite3 "modernc.org/sqlite/lib"
)

// QueryResult is the response of a read-only query (contract §5).
type QueryResult struct {
	Columns []string `json:"columns"`
	Rows    [][]any  `json:"rows"`
}

// QueryError is a failed user query. ReadOnly is set when the statement tried to write.
type QueryError struct {
	ReadOnly bool
	Err      error
}

func (e *QueryError) Error() string { return e.Err.Error() }
func (e *QueryError) Unwrap() error { return e.Err }

// readPragmasWithArgument only read, even though they take an argument.
var readPragmasWithArgument = map[string]bool{
	"table_info": true, "table_xinfo": true, "table_list": true, "index_list": true,
	"index_info": true, "index_xinfo": true, "foreign_key_list": true, "foreign_key_check": true,
	"integrity_check": true, "quick_check": true,
}

// actionPragmas change state even without an argument.
var actionPragmas = map[string]bool{
	"optimize": true, "wal_checkpoint": true, "incremental_vacuum": true, "shrink_memory": true,
}

// readOnlyAuthorizer admits reads only. The connection is also opened mode=ro with query_only, so
// this is the first of three walls; it is the one that also stops ATTACH and pragma writes.
func readOnlyAuthorizer(action sqlite.AuthorizerActionCode, arg1, arg2, _, _ string) sqlite.AuthorizerReturnCode {
	switch action {
	case sqlite.AuthSelect, sqlite.AuthRead, sqlite.AuthFunction, sqlite.AuthRecursive,
		sqlite.AuthTransaction, sqlite.AuthSavepoint:
		return sqlite.AuthorizerOK
	case sqlite.AuthPragma:
		if actionPragmas[arg1] || (arg2 != "" && !readPragmasWithArgument[arg1]) {
			return sqlite.AuthorizerDeny
		}
		return sqlite.AuthorizerOK
	default:
		return sqlite.AuthorizerDeny
	}
}

type connector struct {
	driver *sqlite.Driver
	dsn    string
}

func (c connector) Connect(context.Context) (driver.Conn, error) { return c.driver.Open(c.dsn) }
func (c connector) Driver() driver.Driver                        { return c.driver }

func openQueryPool(ctx context.Context, path string) (*sql.DB, error) {
	d := &sqlite.Driver{}
	d.RegisterConnectionHook(func(conn sqlite.ExecQuerierContext, _ string) error {
		reg, ok := conn.(sqlite.AuthorizerRegisterer)
		if !ok {
			return fmt.Errorf("sqlite driver offers no authorizer")
		}
		return reg.RegisterAuthorizer(readOnlyAuthorizer)
	})
	db := sql.OpenDB(connector{driver: d, dsn: dsn(path, url.Values{"mode": {"ro"}, "_query_only": {"1"}})})
	if err := db.PingContext(ctx); err != nil {
		db.Close()
		return nil, fmt.Errorf("open query connection: %w", err)
	}
	return db, nil
}

// isWriteRefusal reports whether err is SQLite refusing a write: the authorizer's SQLITE_AUTH or
// the connection's SQLITE_READONLY.
func isWriteRefusal(err error) bool {
	var se *sqlite.Error
	if !errors.As(err, &se) {
		return false
	}
	switch se.Code() & 0xff {
	case sqlite3.SQLITE_AUTH, sqlite3.SQLITE_READONLY:
		return true
	}
	return false
}

// Query runs one user statement on the read-only query connection. JSON columns come back as
// stored text.
func (s *Store) Query(ctx context.Context, query string, args []any) (*QueryResult, error) {
	fail := func(err error) (*QueryResult, error) {
		return nil, &QueryError{ReadOnly: isWriteRefusal(err), Err: err}
	}
	rows, err := s.q.QueryContext(ctx, query, args...)
	if err != nil {
		return fail(err)
	}
	defer rows.Close()
	cols, err := rows.Columns()
	if err != nil {
		return fail(err)
	}
	res := &QueryResult{Columns: cols, Rows: [][]any{}}
	for rows.Next() {
		vals := make([]any, len(cols))
		ptrs := make([]any, len(cols))
		for i := range vals {
			ptrs[i] = &vals[i]
		}
		if err := rows.Scan(ptrs...); err != nil {
			return fail(err)
		}
		for i, v := range vals {
			if b, ok := v.([]byte); ok {
				vals[i] = string(b)
			}
		}
		res.Rows = append(res.Rows, vals)
	}
	if err := rows.Err(); err != nil {
		return fail(err)
	}
	return res, nil
}
