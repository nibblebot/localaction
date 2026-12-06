package main

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"sync"
	"time"

	_ "modernc.org/sqlite"
)

const schema = `
CREATE TABLE IF NOT EXISTS items (
  id         TEXT PRIMARY KEY,
  title      TEXT NOT NULL DEFAULT '',
  parent_id  TEXT REFERENCES items(id),
  position   TEXT NOT NULL DEFAULT '',
  status     TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'backlog', 'done')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS items_parent ON items(parent_id);
CREATE TABLE IF NOT EXISTS changes (
  seq        INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id  TEXT NOT NULL,
  client_seq INTEGER NOT NULL,
  command    TEXT NOT NULL,
  rows       TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (client_id, client_seq)
);
CREATE TABLE IF NOT EXISTS conflicts (
  id         TEXT PRIMARY KEY,
  change_seq INTEGER NOT NULL,
  client_id  TEXT NOT NULL,
  item_id    TEXT NOT NULL,
  rule       TEXT NOT NULL,
  command    TEXT NOT NULL,
  original   TEXT NOT NULL,
  created_at TEXT NOT NULL
);
`

// Server-assigned timestamps: fixed width so string order is time order.
const timeLayout = "2006-01-02T15:04:05.000Z"

const (
	ruleParentInTrash = "parent_in_trash"
	ruleParentMissing = "parent_missing"
	ruleCycle         = "cycle"
	ruleTargetMissing = "target_missing"
)

type Item struct {
	ID        string  `json:"id"`
	Title     string  `json:"title"`
	ParentID  *string `json:"parent_id"`
	Position  string  `json:"position"`
	Status    string  `json:"status"`
	CreatedAt string  `json:"created_at"`
	UpdatedAt string  `json:"updated_at"`
	DeletedAt *string `json:"deleted_at"`
}

type Conflict struct {
	ID        string `json:"id"`
	ChangeSeq int64  `json:"change_seq"`
	ClientID  string `json:"client_id"`
	ItemID    string `json:"item_id"`
	Rule      string `json:"rule"`
	Command   string `json:"command"`
	Original  string `json:"original"`
	CreatedAt string `json:"created_at"`
}

// RowChange is one after-image shipped on the feed; clients upsert it blindly.
type RowChange struct {
	Table string `json:"table"`
	Row   any    `json:"row"`
}

type Result struct {
	ClientSeq int64    `json:"client_seq,omitempty"`
	Status    string   `json:"status"` // applied | duplicate | rejected
	Seq       int64    `json:"seq,omitempty"`
	Conflicts []string `json:"conflicts,omitempty"`
	Error     string   `json:"error,omitempty"`
}

type Event struct {
	Seq  int64
	Data []byte
}

type Snapshot struct {
	Cursor int64 `json:"cursor"`
	Tables struct {
		Items     []Item     `json:"items"`
		Conflicts []Conflict `json:"conflicts"`
	} `json:"tables"`
}

type Store struct {
	db  *sql.DB
	now func() time.Time
	// mu serializes writers so commit order == seq order == publish order.
	mu     sync.Mutex
	subsMu sync.Mutex
	subs   map[chan Event]struct{}
}

func Open(path string) (*Store, error) {
	dsn := "file:" + path +
		"?_pragma=foreign_keys(1)&_pragma=journal_mode(WAL)&_pragma=busy_timeout(5000)&_txlock=immediate"
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, err
	}
	if _, err := db.Exec(schema); err != nil {
		db.Close()
		return nil, err
	}
	return &Store{db: db, now: time.Now, subs: map[chan Event]struct{}{}}, nil
}

func (s *Store) Close() error { return s.db.Close() }

// Apply runs each command in its own transaction, in order. Rejects do not stop the batch; an
// internal error does, and the caller retries the whole batch (applied commands come back as
// duplicates).
func (s *Store) Apply(clientID string, raws []json.RawMessage) ([]Result, error) {
	results := make([]Result, 0, len(raws))
	for _, raw := range raws {
		cmd, err := parseCommand(raw)
		if err != nil {
			results = append(results, Result{ClientSeq: cmd.ClientSeq, Status: "rejected", Error: err.Error()})
			continue
		}
		res, err := s.applyOne(clientID, cmd)
		if err != nil {
			return results, err
		}
		results = append(results, res)
	}
	return results, nil
}

func (s *Store) applyOne(clientID string, cmd Command) (Result, error) {
	canon, err := json.Marshal(cmd)
	if err != nil {
		return Result{}, err
	}
	res := Result{ClientSeq: cmd.ClientSeq}
	s.mu.Lock()
	defer s.mu.Unlock()
	tx, err := s.db.Begin()
	if err != nil {
		return res, err
	}
	defer tx.Rollback()

	var seq int64
	var stored string
	err = tx.QueryRow(`SELECT seq, command FROM changes WHERE client_id = ? AND client_seq = ?`,
		clientID, cmd.ClientSeq).Scan(&seq, &stored)
	switch {
	case err == nil:
		if stored != string(canon) {
			res.Status, res.Error = "rejected", "client_seq already used by a different command"
			return res, nil
		}
		res.Status, res.Seq = "duplicate", seq
		res.Conflicts, err = conflictRules(tx, seq)
		return res, err
	case !errors.Is(err, sql.ErrNoRows):
		return res, err
	}

	now := s.now().UTC().Format(timeLayout)
	r, err := tx.Exec(`INSERT INTO changes (client_id, client_seq, command, rows, created_at)
		VALUES (?, ?, ?, '[]', ?)`, clientID, cmd.ClientSeq, string(canon), now)
	if err != nil {
		return res, err
	}
	if seq, err = r.LastInsertId(); err != nil {
		return res, err
	}
	a := applier{tx: tx, seq: seq, clientID: clientID, cmd: cmd, canon: string(canon), now: now}
	if err := a.run(); err != nil {
		return res, err
	}
	rows, err := json.Marshal(a.rows)
	if err != nil {
		return res, err
	}
	if _, err := tx.Exec(`UPDATE changes SET rows = ? WHERE seq = ?`, string(rows), seq); err != nil {
		return res, err
	}
	if err := tx.Commit(); err != nil {
		return res, err
	}
	s.publish(Event{Seq: seq, Data: eventJSON(seq, clientID, cmd.ClientSeq, rows)})
	res.Status, res.Seq, res.Conflicts = "applied", seq, a.rules
	return res, nil
}

func conflictRules(tx *sql.Tx, seq int64) ([]string, error) {
	rows, err := tx.Query(`SELECT rule FROM conflicts WHERE change_seq = ? ORDER BY id`, seq)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var rules []string
	for rows.Next() {
		var rule string
		if err := rows.Scan(&rule); err != nil {
			return nil, err
		}
		rules = append(rules, rule)
	}
	return rules, rows.Err()
}

type applier struct {
	tx       *sql.Tx
	seq      int64
	clientID string
	cmd      Command
	canon    string
	now      string
	rows     []RowChange
	rules    []string
}

func (a *applier) run() error {
	item, err := loadItem(a.tx, a.cmd.ID)
	if err != nil {
		return err
	}
	if item == nil && a.cmd.Op != "put" {
		return a.conflict(ruleTargetMissing, a.cmd.intent())
	}
	switch a.cmd.Op {
	case "put":
		if item == nil {
			item = &Item{ID: a.cmd.ID, Status: "open", CreatedAt: a.now}
		}
		for col, v := range a.cmd.Values {
			switch col {
			case "title":
				item.Title = v.(string)
			case "position":
				item.Position = v.(string)
			case "status":
				item.Status = v.(string)
			case "parent_id":
				parent, _, err := a.place(item.ID, nullableString(v), item.ParentID)
				if err != nil {
					return err
				}
				item.ParentID = parent
			}
		}
	case "patch":
		for col, v := range a.cmd.Values {
			switch col {
			case "title":
				item.Title = v.(string)
			case "position":
				item.Position = v.(string)
			case "status":
				item.Status = v.(string)
			}
		}
	case "move":
		parent, rule, err := a.place(item.ID, a.cmd.ParentID, item.ParentID)
		if err != nil {
			return err
		}
		if rule == ruleCycle {
			return nil
		}
		item.ParentID = parent
		if a.cmd.Position != nil {
			item.Position = *a.cmd.Position
		}
	case "delete":
		if item.DeletedAt != nil {
			return nil // already in Trash: keep the original deletion time
		}
		item.DeletedAt = &a.now
	}
	item.UpdatedAt = a.now
	return a.saveItem(item)
}

// place resolves a requested parent. A parent (or ancestor) in Trash or a missing parent sends the
// item to Inbox (nil); a cycle keeps the current parent. Each resolution records a conflict.
func (a *applier) place(id string, requested, current *string) (*string, string, error) {
	if requested == nil {
		return nil, "", nil
	}
	rule, err := placementRule(a.tx, id, *requested)
	if err != nil || rule == "" {
		return requested, "", err
	}
	if err := a.conflict(rule, map[string]any{"parent_id": *requested}); err != nil {
		return nil, rule, err
	}
	if rule == ruleCycle {
		return current, rule, nil
	}
	return nil, rule, nil
}

func placementRule(tx *sql.Tx, id, parentID string) (string, error) {
	cur := parentID
	for range 10_000 {
		if cur == id {
			return ruleCycle, nil
		}
		var parent, deleted sql.NullString
		err := tx.QueryRow(`SELECT parent_id, deleted_at FROM items WHERE id = ?`, cur).Scan(&parent, &deleted)
		if errors.Is(err, sql.ErrNoRows) {
			return ruleParentMissing, nil
		}
		if err != nil {
			return "", err
		}
		if deleted.Valid {
			return ruleParentInTrash, nil
		}
		if !parent.Valid {
			return "", nil
		}
		cur = parent.String
	}
	return "", fmt.Errorf("ancestor chain of %q too deep", parentID)
}

func (a *applier) conflict(rule string, original map[string]any) error {
	orig, err := json.Marshal(original)
	if err != nil {
		return err
	}
	c := Conflict{
		ID:        fmt.Sprintf("conflict-%d-%d", a.seq, len(a.rules)+1),
		ChangeSeq: a.seq,
		ClientID:  a.clientID,
		ItemID:    a.cmd.ID,
		Rule:      rule,
		Command:   a.canon,
		Original:  string(orig),
		CreatedAt: a.now,
	}
	_, err = a.tx.Exec(`INSERT INTO conflicts
		(id, change_seq, client_id, item_id, rule, command, original, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		c.ID, c.ChangeSeq, c.ClientID, c.ItemID, c.Rule, c.Command, c.Original, c.CreatedAt)
	if err != nil {
		return err
	}
	a.rules = append(a.rules, rule)
	a.rows = append(a.rows, RowChange{Table: "conflicts", Row: c})
	return nil
}

func (a *applier) saveItem(it *Item) error {
	_, err := a.tx.Exec(`INSERT INTO items
		(id, title, parent_id, position, status, created_at, updated_at, deleted_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (id) DO UPDATE SET title = excluded.title, parent_id = excluded.parent_id,
		  position = excluded.position, status = excluded.status,
		  updated_at = excluded.updated_at, deleted_at = excluded.deleted_at`,
		it.ID, it.Title, it.ParentID, it.Position, it.Status, it.CreatedAt, it.UpdatedAt, it.DeletedAt)
	if err != nil {
		return err
	}
	a.rows = append(a.rows, RowChange{Table: "items", Row: *it})
	return nil
}

const itemColumns = `id, title, parent_id, position, status, created_at, updated_at, deleted_at`

type scanner interface{ Scan(...any) error }

func scanItem(row scanner) (Item, error) {
	var it Item
	err := row.Scan(&it.ID, &it.Title, &it.ParentID, &it.Position, &it.Status,
		&it.CreatedAt, &it.UpdatedAt, &it.DeletedAt)
	return it, err
}

func loadItem(tx *sql.Tx, id string) (*Item, error) {
	it, err := scanItem(tx.QueryRow(`SELECT `+itemColumns+` FROM items WHERE id = ?`, id))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &it, nil
}

func eventJSON(seq int64, clientID string, clientSeq int64, rows []byte) []byte {
	data, _ := json.Marshal(struct {
		Seq       int64           `json:"seq"`
		ClientID  string          `json:"client_id"`
		ClientSeq int64           `json:"client_seq"`
		Rows      json.RawMessage `json:"rows"`
	}{seq, clientID, clientSeq, rows})
	return data
}

// ChangesAfter returns up to limit feed events with seq > after, oldest first.
func (s *Store) ChangesAfter(after int64, limit int) ([]Event, error) {
	rows, err := s.db.Query(`SELECT seq, client_id, client_seq, rows FROM changes
		WHERE seq > ? ORDER BY seq LIMIT ?`, after, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var events []Event
	for rows.Next() {
		var seq, clientSeq int64
		var clientID, changed string
		if err := rows.Scan(&seq, &clientID, &clientSeq, &changed); err != nil {
			return nil, err
		}
		events = append(events, Event{Seq: seq, Data: eventJSON(seq, clientID, clientSeq, []byte(changed))})
	}
	return events, rows.Err()
}

// Snapshot holds the writer lock so the cursor matches the rows exactly.
func (s *Store) Snapshot() (Snapshot, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var snap Snapshot
	if err := s.db.QueryRow(`SELECT COALESCE(MAX(seq), 0) FROM changes`).Scan(&snap.Cursor); err != nil {
		return snap, err
	}
	snap.Tables.Items = []Item{}
	snap.Tables.Conflicts = []Conflict{}
	rows, err := s.db.Query(`SELECT ` + itemColumns + ` FROM items ORDER BY id`)
	if err != nil {
		return snap, err
	}
	defer rows.Close()
	for rows.Next() {
		it, err := scanItem(rows)
		if err != nil {
			return snap, err
		}
		snap.Tables.Items = append(snap.Tables.Items, it)
	}
	if err := rows.Err(); err != nil {
		return snap, err
	}
	crows, err := s.db.Query(`SELECT id, change_seq, client_id, item_id, rule, command, original,
		created_at FROM conflicts ORDER BY id`)
	if err != nil {
		return snap, err
	}
	defer crows.Close()
	for crows.Next() {
		var c Conflict
		if err := crows.Scan(&c.ID, &c.ChangeSeq, &c.ClientID, &c.ItemID, &c.Rule, &c.Command,
			&c.Original, &c.CreatedAt); err != nil {
			return snap, err
		}
		snap.Tables.Conflicts = append(snap.Tables.Conflicts, c)
	}
	return snap, crows.Err()
}

// Subscribe registers a live feed listener. A listener that falls 256 events behind is closed;
// its client reconnects from its cursor.
func (s *Store) Subscribe() chan Event {
	ch := make(chan Event, 256)
	s.subsMu.Lock()
	s.subs[ch] = struct{}{}
	s.subsMu.Unlock()
	return ch
}

func (s *Store) Unsubscribe(ch chan Event) {
	s.subsMu.Lock()
	defer s.subsMu.Unlock()
	if _, ok := s.subs[ch]; ok {
		delete(s.subs, ch)
		close(ch)
	}
}

func (s *Store) publish(ev Event) {
	s.subsMu.Lock()
	defer s.subsMu.Unlock()
	for ch := range s.subs {
		select {
		case ch <- ev:
		default:
			delete(s.subs, ch)
			close(ch)
		}
	}
}
