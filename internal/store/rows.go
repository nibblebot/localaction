package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"strings"
)

// Row is a full row image keyed by column: TEXT as string, INTEGER as int64, NULL as nil, and
// JSON columns as json.RawMessage, so it encodes exactly as contract §1 describes.
type Row map[string]any

// Querier is satisfied by *sql.DB, *sql.Tx, and *sql.Conn.
type Querier interface {
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
}

// QuoteIdent quotes an SQL identifier.
func QuoteIdent(name string) string { return `"` + strings.ReplaceAll(name, `"`, `""`) + `"` }

// ReadRow returns the row of table with that id, or nil when it does not exist.
func ReadRow(ctx context.Context, q Querier, table, id string) (Row, error) {
	rows, err := ReadRows(ctx, q, table, `id = ?`, id)
	if err != nil || len(rows) == 0 {
		return nil, err
	}
	return rows[0], nil
}

// ReadRows returns the rows of table matching where (all rows when empty), ordered by id.
func ReadRows(ctx context.Context, q Querier, table, where string, args ...any) ([]Row, error) {
	query := `SELECT * FROM ` + QuoteIdent(table)
	if where != "" {
		query += ` WHERE ` + where
	}
	rows, err := q.QueryContext(ctx, query+` ORDER BY id`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	cols, err := rows.Columns()
	if err != nil {
		return nil, err
	}
	out := []Row{}
	for rows.Next() {
		vals := make([]any, len(cols))
		ptrs := make([]any, len(cols))
		for i := range vals {
			ptrs[i] = &vals[i]
		}
		if err := rows.Scan(ptrs...); err != nil {
			return nil, err
		}
		row := make(Row, len(cols))
		for i, col := range cols {
			v := vals[i]
			if b, ok := v.([]byte); ok {
				v = string(b)
			}
			if s, ok := v.(string); ok && IsJSONColumn(table, col) {
				if !json.Valid([]byte(s)) {
					return nil, fmt.Errorf("%s.%s holds invalid JSON", table, col)
				}
				v = json.RawMessage(s)
			}
			row[col] = v
		}
		out = append(out, row)
	}
	return out, rows.Err()
}
