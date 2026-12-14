-- 0002_logbook: done items step aside (contract §9). Inbox shows open and backlog items, unless
-- the user has edited its definition; the Logbook seed view lists done items, newest first,
-- between Backlog and Trash. No schema change: the version bump makes clients re-download the
-- snapshot, which carries these rows.

UPDATE views
SET filter = '{"status":["open","backlog"]}',
  updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE id = 'inbox' AND scope = '{"type":"inbox"}' AND filter = '{}' AND group_by = 'status'
  AND sort = 'position';

-- A client may already have written a row with this id; it is kept as it is.
INSERT INTO views (id, name, position, scope, filter, group_by, sort, created_at, updated_at)
VALUES
  ('logbook', 'Logbook', 'a3V', '{"type":"all"}', '{"status":["done"]}', 'area', '-completed_at',
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
ON CONFLICT (id) DO NOTHING;
