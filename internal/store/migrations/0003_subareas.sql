-- 0003_subareas: areas nest up to two levels (contract §2 invariant 3). parent_id null is a
-- top-level area; otherwise it names the top-level area the sub-area sits in. The depth cap
-- depends on other rows, so the server enforces it (conflict rule area_too_deep), not a CHECK.

ALTER TABLE areas ADD COLUMN parent_id TEXT REFERENCES areas (id)
  CHECK (parent_id IS NULL OR parent_id <> id);

CREATE INDEX areas_by_parent ON areas (parent_id, position, id) WHERE parent_id IS NOT NULL;
