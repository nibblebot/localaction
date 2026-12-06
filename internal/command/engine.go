// Package command validates client commands and applies them to the store: one transaction per
// accepted command, writing rows, conflict rows (contract §7), and exactly one change-log entry.
package command

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"time"

	"github.com/nibblebot/localaction/internal/contract"
	"github.com/nibblebot/localaction/internal/store"
)

// TimeLayout is the server timestamp format: UTC RFC 3339 with milliseconds (contract §1).
const TimeLayout = "2006-01-02T15:04:05.000Z"

// Result statuses.
const (
	StatusApplied  = "applied"
	StatusRejected = "rejected"
)

// Result is one entry of a push response (contract §5).
type Result struct {
	ClientSeq int64         `json:"client_seq"`
	Status    string        `json:"status"`
	Seq       int64         `json:"seq,omitempty"`
	Duplicate bool          `json:"duplicate,omitempty"`
	Change    *store.Change `json:"change,omitempty"`
	Error     *Reject       `json:"error,omitempty"`
}

// Engine applies push batches.
type Engine struct {
	store   *store.Store
	now     func() time.Time
	publish func(store.Change)
	specs   map[string]*tableSpec
}

// NewEngine returns an engine writing to s. now stamps timestamps. publish, if non-nil, receives
// each new change after its commit, in seq order, while the writer lock is still held; it must
// not block.
func NewEngine(s *store.Store, now func() time.Time, publish func(store.Change)) *Engine {
	return &Engine{store: s, now: now, publish: publish, specs: shippedSpecs}
}

// Push validates and applies each command of the batch in order, each in its own transaction.
// Rejects do not stop the batch; an internal error does and is returned with the results so far.
func (e *Engine) Push(ctx context.Context, b *Batch) ([]Result, error) {
	results := make([]Result, 0, len(b.Commands))
	for _, rc := range b.Commands {
		cmd, rej := parse(rc, b.SchemaVersion, e.store, e.specs)
		if rej != nil {
			results = append(results, Result{ClientSeq: rc.ClientSeq, Status: StatusRejected, Error: rej})
			continue
		}
		res, err := e.apply(ctx, b.ClientID, cmd)
		if err != nil {
			return results, err
		}
		results = append(results, res)
	}
	return results, nil
}

func (e *Engine) apply(ctx context.Context, clientID string, cmd *Command) (Result, error) {
	res := Result{ClientSeq: cmd.ClientSeq}
	var change *store.Change
	err := e.store.Write(ctx, func(tx *sql.Tx) error {
		prev, err := store.ChangeByClient(ctx, tx, clientID, cmd.ClientSeq)
		if err != nil {
			return err
		}
		if prev != nil {
			if bytes.Equal(prev.Command, cmd.Canonical) {
				res.Status, res.Seq, res.Duplicate, res.Change = StatusApplied, prev.Seq, true, prev
			} else {
				res.Status = StatusRejected
				res.Error = reject(contract.RejectSeqReused,
					"client_seq %d was already used for a different command (seq %d)", cmd.ClientSeq, prev.Seq)
			}
			return nil
		}

		now := e.now().UTC().Format(TimeLayout)
		r, err := tx.ExecContext(ctx, `INSERT INTO changes (client_id, client_seq, command, rows, created_at)
			VALUES (?, ?, ?, '[]', ?)`, clientID, cmd.ClientSeq, string(cmd.Canonical), now)
		if err != nil {
			return err
		}
		seq, err := r.LastInsertId()
		if err != nil {
			return err
		}
		a := &applier{ctx: ctx, tx: tx, cmd: cmd, spec: e.specs[cmd.Table], clientID: clientID,
			seq: seq, now: now, rows: []store.RowChange{}}
		if err := a.run(); err != nil {
			return err
		}
		rows, err := json.Marshal(a.rows)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `UPDATE changes SET rows = ? WHERE seq = ?`, string(rows), seq); err != nil {
			return err
		}
		change = &store.Change{Seq: seq, ClientID: clientID, ClientSeq: cmd.ClientSeq, CreatedAt: now,
			Command: cmd.Canonical, Rows: rows}
		res.Status, res.Seq, res.Change = StatusApplied, seq, change
		return nil
	}, func() {
		if change != nil && e.publish != nil {
			e.publish(*change)
		}
	})
	return res, err
}
