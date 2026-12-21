package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/nibblebot/localaction/internal/contract"
)

func openTest(t *testing.T) *Store {
	t.Helper()
	s, err := Open(context.Background(), filepath.Join(t.TempDir(), "test.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Close() })
	return s
}

func TestContractSchemaVersionIsNewestMigration(t *testing.T) {
	ms, err := LoadMigrations(Migrations())
	if err != nil {
		t.Fatal(err)
	}
	if got := ms[len(ms)-1].Version; got != contract.SchemaVersion() {
		t.Fatalf("contract.json schema_version %d, newest migration %d", contract.SchemaVersion(), got)
	}
}

func TestOpenFromEmptyAppliesMigrationsAndSeeds(t *testing.T) {
	ctx := context.Background()
	s := openTest(t)
	if s.Version() != contract.SchemaVersion() {
		t.Fatalf("version %d", s.Version())
	}
	var userVersion int
	if err := s.w.QueryRow(`PRAGMA user_version`).Scan(&userVersion); err != nil || userVersion != contract.SchemaVersion() {
		t.Fatalf("user_version %d, err %v", userVersion, err)
	}
	var fk int
	var journal string
	if err := s.w.QueryRow(`PRAGMA foreign_keys`).Scan(&fk); err != nil || fk != 1 {
		t.Fatalf("foreign_keys %d, err %v", fk, err)
	}
	if err := s.w.QueryRow(`PRAGMA journal_mode`).Scan(&journal); err != nil || journal != "wal" {
		t.Fatalf("journal_mode %q, err %v", journal, err)
	}
	if len(s.ServerID()) != 32 {
		t.Fatalf("server id %q", s.ServerID())
	}
	snap, err := s.Snapshot(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if snap.Cursor != 0 || snap.SchemaVersion != contract.SchemaVersion() {
		t.Fatalf("cursor %d version %d", snap.Cursor, snap.SchemaVersion)
	}
	if got := slices.Sorted(maps.Keys(snap.Tables)); !slices.Equal(got, slices.Sorted(slices.Values(contract.Tables()))) {
		t.Fatalf("snapshot tables %v", got)
	}
	var ids []string
	for _, v := range snap.Tables["views"] {
		ids = append(ids, v["id"].(string))
		if _, ok := v["scope"].(json.RawMessage); !ok {
			t.Fatalf("scope travels as %T, want a JSON value", v["scope"])
		}
	}
	if !slices.Equal(ids, []string{"backlog", "inbox", "logbook", "today", "trash", "week"}) {
		t.Fatalf("seed views %v", ids)
	}
}

// 0002 hides done items in an Inbox that still has its first definition and leaves an edited one
// alone; both databases gain the Logbook.
func TestLogbookMigrationKeepsAnEditedInbox(t *testing.T) {
	ctx := context.Background()
	first := fstest.MapFS{"0001_init.sql": {Data: shipped(t)}}
	paths := map[string]string{}
	for _, name := range []string{"seeded", "edited"} {
		paths[name] = filepath.Join(t.TempDir(), name+".sqlite")
		s, err := OpenMigrations(ctx, paths[name], first)
		if err != nil {
			t.Fatal(err)
		}
		if name == "edited" {
			if _, err := s.w.Exec(`UPDATE views SET group_by = 'none' WHERE id = 'inbox'`); err != nil {
				t.Fatal(err)
			}
		}
		s.Close()
	}
	for name, want := range map[string]string{
		"seeded": `{"status":["open","backlog"]}`,
		"edited": `{}`,
	} {
		s, err := Open(ctx, paths[name])
		if err != nil {
			t.Fatal(err)
		}
		var filter, logbook string
		if err := s.w.QueryRow(`SELECT filter FROM views WHERE id = 'inbox'`).Scan(&filter); err != nil || filter != want {
			t.Errorf("%s: Inbox filter %s, want %s (err %v)", name, filter, want, err)
		}
		if err := s.w.QueryRow(`SELECT filter FROM views WHERE id = 'logbook'`).Scan(&logbook); err != nil ||
			logbook != `{"status":["done"]}` {
			t.Errorf("%s: Logbook filter %s (err %v)", name, logbook, err)
		}
		s.Close()
	}
}

func TestReopenKeepsServerIDAndSkipsAppliedMigrations(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "db.sqlite")
	a, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	id := a.ServerID()
	a.Close()
	b, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer b.Close()
	if b.ServerID() != id {
		t.Fatalf("server id changed: %s -> %s", id, b.ServerID())
	}
	var views int
	if err := b.w.QueryRow(`SELECT COUNT(*) FROM views`).Scan(&views); err != nil || views != 6 {
		t.Fatalf("views %d (seed re-applied?), err %v", views, err)
	}
}

// 0006 maps the twelve hand-drawn area icons to Lucide names; every existing icon must still
// validate after the migration.
func TestAreaIconMigrationMapsLegacyIconsToLucide(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "db.sqlite")
	legacy := fstest.MapFS{}
	names, err := fs.Glob(os.DirFS("migrations"), "000[1-5]_*.sql")
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range names {
		data, err := os.ReadFile("migrations/" + name)
		if err != nil {
			t.Fatal(err)
		}
		legacy[name] = &fstest.MapFile{Data: data}
	}
	s, err := OpenMigrations(ctx, path, legacy)
	if err != nil {
		t.Fatal(err)
	}
	mappings := map[string]string{
		"home": "house", "work": "briefcase", "health": "heart-pulse",
		"learn": "graduation-cap", "money": "circle-dollar-sign",
		"shop": "shopping-cart", "travel": "plane", "star": "star",
		"nature": "leaf", "code": "code", "music": "eighth-notes", "family": "users",
	}
	for old := range mappings {
		if _, err := s.w.Exec(`INSERT INTO areas (id, name, position, icon, created_at, updated_at)
			VALUES (?, ?, 'a0', ?, '2026-12-06T09:30:00.000Z', '2026-12-06T09:30:00.000Z')`,
			"legacy-"+old, old, old); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := s.w.Exec(`INSERT INTO areas (id, name, position, icon, created_at, updated_at)
		VALUES ('current', 'Current', 'a0', 'sparkles', '2026-12-06T09:30:00.000Z', '2026-12-06T09:30:00.000Z')`); err != nil {
		t.Fatal(err)
	}
	s.Close()

	migrated, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer migrated.Close()
	for old, want := range mappings {
		var got string
		if err := migrated.w.QueryRow(`SELECT icon FROM areas WHERE id = ?`, "legacy-"+old).Scan(&got); err != nil {
			t.Fatal(err)
		}
		if got != want {
			t.Errorf("legacy icon %s migrated to %q, want %q", old, got, want)
		}
		if !contract.InEnum("icon", got) {
			t.Errorf("migrated icon %q is not in the Lucide icon set", got)
		}
	}
	var current string
	if err := migrated.w.QueryRow(`SELECT icon FROM areas WHERE id = 'current'`).Scan(&current); err != nil ||
		current != "sparkles" {
		t.Errorf("Lucide icon changed by migration: %q (err %v)", current, err)
	}
}

func TestOpenRefusesNewerDatabase(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "db.sqlite")
	s, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.w.Exec(`PRAGMA user_version = 9`); err != nil {
		t.Fatal(err)
	}
	s.Close()
	if _, err := Open(ctx, path); err == nil || !strings.Contains(err.Error(), "newer") {
		t.Fatalf("err %v, want newer-schema error", err)
	}
}

func shipped(t *testing.T) []byte {
	t.Helper()
	b, err := os.ReadFile("migrations/0001_init.sql")
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func TestLoadMigrationsRejectsGapsAndBadNames(t *testing.T) {
	init := &fstest.MapFile{Data: shipped(t)}
	for name, fsys := range map[string]fstest.MapFS{
		"gap":      {"0001_init.sql": init, "0003_x.sql": {Data: []byte("SELECT 1;")}},
		"bad name": {"0001_init.sql": init, "2_x.sql": {Data: []byte("SELECT 1;")}},
		"empty":    {},
		"bad rename": {"0001_init.sql": init, "0002_x.sql": {
			Data: []byte("-- rename-column: items -> x\nSELECT 1;")}},
	} {
		if _, err := LoadMigrations(fsys); err == nil {
			t.Errorf("%s: loaded", name)
		}
	}
}

// A second, test-only migration renames a table and a column and drops one; the aliases come
// from its header comments.
func renameMigrations(t *testing.T) fstest.MapFS {
	return fstest.MapFS{
		"0001_init.sql": {Data: shipped(t)},
		"0002_rename.sql": {Data: []byte(`-- 0002_rename: test-only rename.
-- rename-table: people -> persons
-- rename-column: persons.name -> display_name
-- rename-column: items.body -> notes

ALTER TABLE people RENAME TO persons;
ALTER TABLE persons RENAME COLUMN name TO display_name;
ALTER TABLE items RENAME COLUMN body TO notes;
ALTER TABLE areas DROP COLUMN color;
`)},
	}
}

func TestMigrationWithRenameAliases(t *testing.T) {
	ctx := context.Background()
	s, err := OpenMigrations(ctx, filepath.Join(t.TempDir(), "db.sqlite"), renameMigrations(t))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	if s.Version() != 2 {
		t.Fatalf("version %d", s.Version())
	}
	if s.Schema().Synced("people") != nil || s.Schema().Synced("persons") == nil {
		t.Fatal("schema does not reflect the table rename")
	}
	if s.Schema().Table("areas").Has("color") {
		t.Fatal("dropped column still listed")
	}

	cols := []string{"name", "id"}
	if got := s.Translate(1, "people", cols); got != "persons" || !slices.Equal(cols, []string{"display_name", "id"}) {
		t.Fatalf("v1 people.name -> %s.%v", got, cols)
	}
	cols = []string{"body", "title"}
	if got := s.Translate(1, "items", cols); got != "items" || !slices.Equal(cols, []string{"notes", "title"}) {
		t.Fatalf("v1 items.body -> %s.%v", got, cols)
	}
	cols = []string{"name"}
	if got := s.Translate(2, "persons", cols); got != "persons" || cols[0] != "name" {
		t.Fatalf("current-version names must not be aliased: %s.%v", got, cols)
	}
	// The shipped migration has no aliases.
	ms, _ := LoadMigrations(Migrations())
	if len(ms[0].Renames) != 0 {
		t.Fatalf("0001 renames %v", ms[0].Renames)
	}
}

func TestSchemaIntrospection(t *testing.T) {
	s := openTest(t)
	items := s.Schema().Synced("items")
	if items == nil {
		t.Fatal("no items table")
	}
	want := map[string]Column{
		"id":        {Name: "id", Type: "TEXT", Nullable: false},
		"title":     {Name: "title", Type: "TEXT", Nullable: false},
		"parent_id": {Name: "parent_id", Type: "TEXT", Nullable: true},
	}
	for _, c := range items.Columns {
		if w, ok := want[c.Name]; ok && c != w {
			t.Errorf("column %+v, want %+v", c, w)
		}
	}
	if s.Schema().Synced("changes") != nil || s.Schema().Synced("meta") != nil {
		t.Error("server-only tables reported as synced")
	}
	if got := s.Schema().SyncedTables(); !slices.Equal(got, []string{"areas", "people", "items", "views", "conflicts"}) {
		t.Errorf("synced tables %v", got)
	}
}

func TestQueryIsReadOnly(t *testing.T) {
	ctx := context.Background()
	s := openTest(t)
	res, err := s.Query(ctx, `SELECT id, scope FROM views WHERE id = ?`, []any{"inbox"})
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(res.Columns, []string{"id", "scope"}) || len(res.Rows) != 1 ||
		res.Rows[0][1] != `{"type":"inbox"}` {
		t.Fatalf("result %+v", res)
	}
	if res, err := s.Query(ctx, `SELECT name FROM pragma_table_info('items') LIMIT 1`, nil); err != nil ||
		res.Rows[0][0] != "id" {
		t.Fatalf("table-valued pragma: %+v %v", res, err)
	}
	if _, err := s.Query(ctx, `PRAGMA user_version`, nil); err != nil {
		t.Fatalf("reading a pragma: %v", err)
	}
	attachPath := filepath.Join(t.TempDir(), "other.sqlite")
	writes := []string{
		`INSERT INTO people (id, name, created_at, updated_at) VALUES ('p', 'x', 'a', 'a')`,
		`UPDATE views SET name = 'x'`,
		`DELETE FROM views`,
		`CREATE TABLE t (x)`,
		`CREATE TEMP TABLE t (x)`,
		`DROP TABLE views`,
		`ATTACH '` + attachPath + `' AS other`,
		`ATTACH ':memory:' AS mem`,
		`VACUUM INTO '` + filepath.Join(t.TempDir(), "copy.sqlite") + `'`,
		`PRAGMA user_version = 7`,
		`PRAGMA query_only = 0`,
		`PRAGMA journal_mode = DELETE`,
		`PRAGMA wal_checkpoint`,
		`REPLACE INTO meta (key, value) VALUES ('server_id', 'x')`,
	}
	for _, q := range writes {
		_, err := s.Query(ctx, q, nil)
		var qe *QueryError
		if err == nil || !errors.As(err, &qe) || !qe.ReadOnly {
			t.Errorf("%s: err %v, want a read-only refusal", q, err)
		}
	}
	if _, err := os.Stat(attachPath); !os.IsNotExist(err) {
		t.Errorf("ATTACH created %s", attachPath)
	}
	var qe *QueryError
	if _, err := s.Query(ctx, `SELEC 1`, nil); err == nil || !errors.As(err, &qe) || qe.ReadOnly {
		t.Errorf("syntax error: %v, want a non-read-only query error", err)
	}
	var name string
	if err := s.w.QueryRow(`SELECT name FROM views WHERE id = 'inbox'`).Scan(&name); err != nil || name != "Inbox" {
		t.Fatalf("views changed: %q %v", name, err)
	}
}

func TestTrimAndLogBounds(t *testing.T) {
	ctx := context.Background()
	s := openTest(t)
	first, latest, err := s.LogBounds(ctx)
	if err != nil || first != 1 || latest != 0 {
		t.Fatalf("empty log bounds %d %d %v", first, latest, err)
	}
	for i := 1; i <= 3; i++ {
		err := s.Write(ctx, func(tx *sql.Tx) error {
			_, err := tx.Exec(`INSERT INTO changes (client_id, client_seq, command, rows, created_at)
				VALUES ('c', ?, '{}', '[]', 't')`, i)
			return err
		}, nil)
		if err != nil {
			t.Fatal(err)
		}
	}
	if err := s.TrimChangesBefore(ctx, 3); err != nil {
		t.Fatal(err)
	}
	if first, latest, _ = s.LogBounds(ctx); first != 3 || latest != 3 {
		t.Fatalf("bounds after trim %d %d", first, latest)
	}
	if err := s.TrimChangesBefore(ctx, 4); err != nil {
		t.Fatal(err)
	}
	// The latest seq survives an empty log, so cursors stay comparable.
	if first, latest, _ = s.LogBounds(ctx); first != 4 || latest != 3 {
		t.Fatalf("bounds after full trim %d %d", first, latest)
	}
	snap, _ := s.Snapshot(ctx)
	if snap.Cursor != 3 {
		t.Fatalf("snapshot cursor %d", snap.Cursor)
	}
}
