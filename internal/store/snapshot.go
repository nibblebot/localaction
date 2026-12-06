package store

import (
	"context"
	"database/sql"
)

// Snapshot is every synced row plus the cursor they reflect (contract §5).
type Snapshot struct {
	ServerID      string           `json:"server_id"`
	SchemaVersion int              `json:"schema_version"`
	Cursor        int64            `json:"cursor"`
	Tables        map[string][]Row `json:"tables"`
}

// Snapshot reads every synced table, deleted rows included, and the latest seq in one read
// transaction, so the cursor is exactly the last change the rows contain.
func (s *Store) Snapshot(ctx context.Context) (*Snapshot, error) {
	snap := &Snapshot{ServerID: s.serverID, SchemaVersion: s.version, Tables: map[string][]Row{}}
	err := s.read(ctx, func(tx *sql.Tx) error {
		var err error
		if snap.Cursor, err = latestSeq(ctx, tx); err != nil {
			return err
		}
		for _, table := range s.schema.SyncedTables() {
			if snap.Tables[table], err = ReadRows(ctx, tx, table, ""); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return snap, nil
}
