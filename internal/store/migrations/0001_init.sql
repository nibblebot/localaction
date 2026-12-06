-- 0001_init: initial LocalAction v2 schema. Contract: docs/v2/contract.md §2.
-- Synced tables: areas, items, people, views, conflicts. Server-only: changes, meta.
-- Enumerations that may grow (area colours, view group_by/sort) are validated by the server
-- against internal/contract/contract.json, not by CHECK constraints, so adding a value needs no
-- table rebuild.

CREATE TABLE areas (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  position TEXT NOT NULL,
  color TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
) STRICT;

CREATE TABLE people (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
) STRICT;

CREATE TABLE items (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('project', 'task')),
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  position TEXT NOT NULL,
  area_id TEXT REFERENCES areas (id),
  parent_id TEXT REFERENCES items (id),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'backlog', 'done')),
  completed_at TEXT,
  date TEXT CHECK (date IS NULL OR date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  assignee_id TEXT REFERENCES people (id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT,
  -- Projects are always roots.
  CHECK (kind = 'task' OR parent_id IS NULL),
  -- area_id is stored on roots only; descendants inherit it through the tree.
  CHECK (parent_id IS NULL OR area_id IS NULL),
  CHECK ((status = 'done') = (completed_at IS NOT NULL)),
  CHECK (parent_id IS NULL OR parent_id <> id)
) STRICT;

CREATE INDEX items_by_parent ON items (parent_id, position, id) WHERE parent_id IS NOT NULL;
CREATE INDEX items_roots_by_area ON items (area_id, position, id) WHERE parent_id IS NULL;
CREATE INDEX items_by_date ON items (date) WHERE date IS NOT NULL;
CREATE INDEX items_by_assignee ON items (assignee_id) WHERE assignee_id IS NOT NULL;

CREATE TABLE views (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  position TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (json_valid(scope)),
  filter TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(filter)),
  group_by TEXT NOT NULL DEFAULT 'none',
  sort TEXT NOT NULL DEFAULT 'position',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
) STRICT;

CREATE TABLE conflicts (
  id TEXT PRIMARY KEY,
  seq INTEGER NOT NULL,
  client_id TEXT NOT NULL,
  client_seq INTEGER NOT NULL,
  op TEXT NOT NULL,
  row_table TEXT NOT NULL,
  row_id TEXT NOT NULL,
  rule TEXT NOT NULL,
  command TEXT NOT NULL CHECK (json_valid(command)),
  detail TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(detail)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
) STRICT;

CREATE INDEX conflicts_by_seq ON conflicts (seq);

-- One row per accepted command, written in the same transaction as its table writes.
-- rows: JSON array of {"table", "id", "row"} after-images, including conflicts rows.
CREATE TABLE changes (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id TEXT NOT NULL,
  client_seq INTEGER NOT NULL,
  command TEXT NOT NULL CHECK (json_valid(command)),
  rows TEXT NOT NULL CHECK (json_valid(rows)),
  created_at TEXT NOT NULL,
  UNIQUE (client_id, client_seq)
) STRICT;

-- Server-only settings; the server writes server_id (random) on first start.
CREATE TABLE meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
) STRICT;

-- Seed views (contract §9). Editable and deletable like any row.
INSERT INTO views (id, name, position, scope, filter, group_by, sort, created_at, updated_at)
VALUES
  ('inbox', 'Inbox', 'a0', '{"type":"inbox"}', '{}', 'status', 'position',
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('today', 'Today', 'a1', '{"type":"all"}', '{"status":["open"],"date":{"to":"today"}}', 'area',
    'date', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('week', 'This Week', 'a2', '{"type":"all"}', '{"status":["open"],"date":{"to":"week_end"}}',
    'date', 'date', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('backlog', 'Backlog', 'a3', '{"type":"all"}', '{"status":["backlog"]}', 'area', 'position',
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('trash', 'Trash', 'a4', '{"type":"trash"}', '{}', 'none', '-deleted_at',
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
