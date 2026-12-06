package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
)

// Change is one change-log entry, as stored and as sent to clients (contract §4).
type Change struct {
	Seq       int64           `json:"seq"`
	ClientID  string          `json:"client_id"`
	ClientSeq int64           `json:"client_seq"`
	CreatedAt string          `json:"created_at"`
	Command   json.RawMessage `json:"command"`
	Rows      json.RawMessage `json:"rows"`
}

// RowChange is one after-image inside a change. A nil Row means the row no longer exists.
type RowChange struct {
	Table string `json:"table"`
	ID    string `json:"id"`
	Row   Row    `json:"row"`
}

const changeColumns = `seq, client_id, client_seq, created_at, command, rows`

func scanChange(sc interface{ Scan(...any) error }) (Change, error) {
	var c Change
	var command, rows string
	err := sc.Scan(&c.Seq, &c.ClientID, &c.ClientSeq, &c.CreatedAt, &command, &rows)
	c.Command, c.Rows = json.RawMessage(command), json.RawMessage(rows)
	return c, err
}

// ChangeByClient returns the change logged for (clientID, clientSeq), or nil.
func ChangeByClient(ctx context.Context, q Querier, clientID string, clientSeq int64) (*Change, error) {
	rows, err := q.QueryContext(ctx, `SELECT `+changeColumns+` FROM changes
		WHERE client_id = ? AND client_seq = ?`, clientID, clientSeq)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	if !rows.Next() {
		return nil, rows.Err()
	}
	c, err := scanChange(rows)
	if err != nil {
		return nil, err
	}
	return &c, nil
}

// ChangesAfter returns up to limit changes with seq > after, oldest first.
func (s *Store) ChangesAfter(ctx context.Context, after int64, limit int) ([]Change, error) {
	rows, err := s.r.QueryContext(ctx, `SELECT `+changeColumns+` FROM changes
		WHERE seq > ? ORDER BY seq LIMIT ?`, after, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Change{}
	for rows.Next() {
		c, err := scanChange(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

// latestSeq is the highest seq ever assigned, which survives trimming of the log.
func latestSeq(ctx context.Context, q Querier) (int64, error) {
	rows, err := q.QueryContext(ctx, `SELECT seq FROM sqlite_sequence WHERE name = 'changes'`)
	if err != nil {
		return 0, err
	}
	defer rows.Close()
	var seq int64
	if rows.Next() {
		if err := rows.Scan(&seq); err != nil {
			return 0, err
		}
	}
	return seq, rows.Err()
}

// LogBounds reports, from one read snapshot, the first retained seq and the latest assigned seq.
// With an empty log, first is latest+1. A cursor N is valid when first-1 <= N <= latest.
func (s *Store) LogBounds(ctx context.Context) (first, latest int64, err error) {
	err = s.read(ctx, func(tx *sql.Tx) error {
		if latest, err = latestSeq(ctx, tx); err != nil {
			return err
		}
		var minSeq sql.NullInt64
		if err := tx.QueryRowContext(ctx, `SELECT MIN(seq) FROM changes`).Scan(&minSeq); err != nil {
			return err
		}
		first = latest + 1
		if minSeq.Valid {
			first = minSeq.Int64
		}
		return nil
	})
	return first, latest, err
}

// TrimChangesBefore deletes every change with seq < seq. Tables are never rebuilt from the log,
// so trimming loses only feed history: clients behind the new front get a cursor_expired reset.
func (s *Store) TrimChangesBefore(ctx context.Context, seq int64) error {
	if seq < 1 {
		return errors.New("trim point must be positive")
	}
	return s.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `DELETE FROM changes WHERE seq < ?`, seq)
		return err
	}, nil)
}
