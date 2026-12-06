package store

import (
	"context"
	"database/sql"
	"embed"
	"fmt"
	"io/fs"
	"regexp"
	"strconv"
	"strings"
)

//go:embed migrations/*.sql
var embedded embed.FS

// Migrations returns the shipped migration set.
func Migrations() fs.FS {
	sub, err := fs.Sub(embedded, "migrations")
	if err != nil {
		panic(err)
	}
	return sub
}

// Rename is one alias from a migration header. A table rename has an empty Table; a column
// rename names the table holding the column as it is called at that point of the header.
type Rename struct {
	Table string
	Old   string
	New   string
}

// Migration is one numbered schema step.
type Migration struct {
	Version int
	Name    string
	SQL     string
	Renames []Rename
}

var (
	migrationName = regexp.MustCompile(`^(\d{4})_[a-z0-9_]+\.sql$`)
	identifier    = regexp.MustCompile(`^[a-z_][a-z0-9_]*$`)
)

// LoadMigrations reads NNNN_slug.sql files from the root of fsys. Numbering must be contiguous
// from 0001; the highest number is the schema version.
func LoadMigrations(fsys fs.FS) ([]Migration, error) {
	entries, err := fs.ReadDir(fsys, ".")
	if err != nil {
		return nil, err
	}
	var ms []Migration
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".sql") {
			continue
		}
		m := migrationName.FindStringSubmatch(e.Name())
		if m == nil {
			return nil, fmt.Errorf("migration %s: name must be NNNN_slug.sql", e.Name())
		}
		version, _ := strconv.Atoi(m[1])
		if version != len(ms)+1 {
			return nil, fmt.Errorf("migration %s: expected number %04d (numbering must be contiguous from 0001)",
				e.Name(), len(ms)+1)
		}
		body, err := fs.ReadFile(fsys, e.Name())
		if err != nil {
			return nil, err
		}
		renames, err := parseRenames(string(body))
		if err != nil {
			return nil, fmt.Errorf("migration %s: %w", e.Name(), err)
		}
		ms = append(ms, Migration{Version: version, Name: e.Name(), SQL: string(body), Renames: renames})
	}
	if len(ms) == 0 {
		return nil, fmt.Errorf("no migrations found")
	}
	return ms, nil
}

// parseRenames reads `-- rename-table: old -> new` and `-- rename-column: table.old -> new` from
// the header: the comment and blank lines before the first statement.
func parseRenames(sqlText string) ([]Rename, error) {
	var out []Rename
	for line := range strings.Lines(sqlText) {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		comment, ok := strings.CutPrefix(line, "--")
		if !ok {
			break
		}
		directive, arg, ok := strings.Cut(strings.TrimSpace(comment), ":")
		if !ok || (directive != "rename-table" && directive != "rename-column") {
			continue
		}
		from, to, ok := strings.Cut(arg, "->")
		from, to = strings.TrimSpace(from), strings.TrimSpace(to)
		if !ok || !identifier.MatchString(to) {
			return nil, fmt.Errorf("malformed %s header %q", directive, line)
		}
		r := Rename{Old: from, New: to}
		if directive == "rename-column" {
			table, col, ok := strings.Cut(from, ".")
			if !ok || !identifier.MatchString(table) {
				return nil, fmt.Errorf("malformed rename-column header %q", line)
			}
			r.Table, r.Old = table, col
		}
		if !identifier.MatchString(r.Old) {
			return nil, fmt.Errorf("malformed %s header %q", directive, line)
		}
		out = append(out, r)
	}
	return out, nil
}

// migrate applies every migration newer than PRAGMA user_version, each in its own transaction
// that also advances user_version.
func migrate(ctx context.Context, db *sql.DB, ms []Migration) error {
	var current int
	if err := db.QueryRowContext(ctx, `PRAGMA user_version`).Scan(&current); err != nil {
		return err
	}
	if current > len(ms) {
		return fmt.Errorf("database schema version %d is newer than this binary's %d", current, len(ms))
	}
	for _, m := range ms[current:] {
		if err := applyMigration(ctx, db, m); err != nil {
			return fmt.Errorf("migration %s: %w", m.Name, err)
		}
	}
	return nil
}

func applyMigration(ctx context.Context, db *sql.DB, m Migration) error {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, m.SQL); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, fmt.Sprintf(`PRAGMA user_version = %d`, m.Version)); err != nil {
		return err
	}
	return tx.Commit()
}

// Translate maps a table name and column names a client used at schema version from to the
// current schema by applying, in order, the rename aliases of every newer migration. Columns are
// rewritten in place.
func (s *Store) Translate(from int, table string, columns []string) string {
	for _, m := range s.migrations[min(max(from, 0), len(s.migrations)):] {
		for _, r := range m.Renames {
			switch {
			case r.Table == "" && table == r.Old:
				table = r.New
			case r.Table != "" && r.Table == table:
				for i, c := range columns {
					if c == r.Old {
						columns[i] = r.New
					}
				}
			}
		}
	}
	return table
}
