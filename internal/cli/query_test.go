package cli

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"

	"github.com/nibblebot/localaction/internal/contract"
)

// TestQueryCannotWrite runs writing statements through `localaction query`: each fails with
// read_only (exit 4) and the database is unchanged.
func TestQueryCannotWrite(t *testing.T) {
	srv := startServer(t)
	sc := &scenario{t: t, srv: srv, used: map[string][][]string{}}
	area := sc.one("", "add", "area", "Home")
	sc.one("", "add", "task", "Keep me", "--area", area.ID)
	before := srv.snapshot(t)
	attached := filepath.Join(t.TempDir(), "attached.sqlite")

	for _, sql := range []string{
		`INSERT INTO people (id, name, created_at, updated_at) VALUES ('p1', 'Mallory', 'x', 'x')`,
		`UPDATE items SET title = 'changed'`,
		`DELETE FROM items`,
		`DROP TABLE items`,
		`ATTACH DATABASE '` + attached + `' AS other`,
		`PRAGMA user_version = 99`,
		`CREATE TABLE extra (x)`,
		`INSERT INTO changes (client_id, client_seq, command, rows, created_at) VALUES ('x', 1, '{}', '[]', 'x')`,
		`WITH doomed AS (SELECT id FROM items) DELETE FROM items WHERE id IN doomed`,
		`SELECT 1; DELETE FROM items`,
	} {
		sc.fail("", exitReject, "read_only", "query", sql)
	}
	if after := srv.snapshot(t); !bytes.Equal(before, after) {
		t.Fatalf("database changed:\nbefore %s\nafter  %s", before, after)
	}
	if n := sc.count("PRAGMA user_version"); n != int64(contract.SchemaVersion()) {
		t.Fatalf("user_version %d", n)
	}
	if n := sc.count("SELECT count(*) FROM items WHERE title = 'Keep me'"); n != 1 {
		t.Fatalf("items left: %d", n)
	}
	if _, err := os.Stat(attached); !os.IsNotExist(err) {
		t.Fatalf("ATTACH created %s: %v", attached, err)
	}
}
