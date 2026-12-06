package store

import (
	"context"
	"database/sql"
	"slices"
)

// Column describes one column as SQLite reports it.
type Column struct {
	Name     string `json:"name"`
	Type     string `json:"type"`
	Nullable bool   `json:"nullable"`
}

// Table describes one table.
type Table struct {
	Name    string   `json:"name"`
	Columns []Column `json:"columns"`
}

// Schema is the current schema, read from the database after migrations.
type Schema struct {
	Version int     `json:"schema_version"`
	Tables  []Table `json:"tables"`
}

// serverOnly tables are never synced: clients can neither address nor receive them.
var serverOnly = []string{"changes", "meta"}

// jsonColumns are stored as JSON text and travel as JSON values (contract §1).
var jsonColumns = map[string]map[string]bool{
	"views":     {"scope": true, "filter": true},
	"conflicts": {"command": true, "detail": true},
}

// IsJSONColumn reports whether table.column travels as a JSON value.
func IsJSONColumn(table, column string) bool { return jsonColumns[table][column] }

// Table returns the named table, or nil.
func (s *Schema) Table(name string) *Table {
	for i := range s.Tables {
		if s.Tables[i].Name == name {
			return &s.Tables[i]
		}
	}
	return nil
}

// Synced returns the synced table with that name, or nil for server-only and unknown tables.
func (s *Schema) Synced(name string) *Table {
	if slices.Contains(serverOnly, name) {
		return nil
	}
	return s.Table(name)
}

// SyncedTables lists the synced tables in creation order.
func (s *Schema) SyncedTables() []string {
	var out []string
	for _, t := range s.Tables {
		if !slices.Contains(serverOnly, t.Name) {
			out = append(out, t.Name)
		}
	}
	return out
}

// Has reports whether the table has the column.
func (t *Table) Has(column string) bool {
	for _, c := range t.Columns {
		if c.Name == column {
			return true
		}
	}
	return false
}

// ColumnNames lists the columns in declaration order.
func (t *Table) ColumnNames() []string {
	out := make([]string, len(t.Columns))
	for i, c := range t.Columns {
		out[i] = c.Name
	}
	return out
}

func loadSchema(ctx context.Context, db *sql.DB, version int) (*Schema, error) {
	rows, err := db.QueryContext(ctx,
		`SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite\_%' ESCAPE '\'
		ORDER BY rowid`)
	if err != nil {
		return nil, err
	}
	var names []string
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			rows.Close()
			return nil, err
		}
		names = append(names, name)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	s := &Schema{Version: version}
	for _, name := range names {
		t := Table{Name: name}
		cols, err := db.QueryContext(ctx,
			`SELECT name, type, "notnull", pk FROM pragma_table_info(?) ORDER BY cid`, name)
		if err != nil {
			return nil, err
		}
		for cols.Next() {
			var c Column
			var notNull, pk int
			if err := cols.Scan(&c.Name, &c.Type, &notNull, &pk); err != nil {
				cols.Close()
				return nil, err
			}
			// STRICT tables make primary-key columns NOT NULL even without the keyword.
			c.Nullable = notNull == 0 && pk == 0
			t.Columns = append(t.Columns, c)
		}
		cols.Close()
		if err := cols.Err(); err != nil {
			return nil, err
		}
		s.Tables = append(s.Tables, t)
	}
	return s, nil
}
