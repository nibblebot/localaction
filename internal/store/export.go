package store

import (
	"context"
	"database/sql"
)

// Export is the whole database as one document (contract §5): the snapshot, the change log, and
// when it was taken.
type Export struct {
	Snapshot
	ExportedAt string   `json:"exported_at"`
	Changes    []Change `json:"changes"`
}

// Export reads every synced table, deleted rows included, the latest seq, and every change still
// in the log (oldest first) in one read transaction, so the rows, cursor, and log agree.
// exportedAt is the caller's server-clock stamp in the contract §1 timestamp format.
func (s *Store) Export(ctx context.Context, exportedAt string) (*Export, error) {
	exp := &Export{Snapshot: s.emptySnapshot(), ExportedAt: exportedAt, Changes: []Change{}}
	err := s.read(ctx, func(tx *sql.Tx) error {
		if err := s.readSnapshot(ctx, tx, &exp.Snapshot); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, `SELECT `+changeColumns+` FROM changes ORDER BY seq`)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			c, err := scanChange(rows)
			if err != nil {
				return err
			}
			exp.Changes = append(exp.Changes, c)
		}
		return rows.Err()
	})
	if err != nil {
		return nil, err
	}
	return exp, nil
}
