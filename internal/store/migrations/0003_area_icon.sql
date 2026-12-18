-- 0003_area_icon: an area may carry an icon (contract §2), an id from contract.json `icons` drawn
-- in the area's colour. Like `color`, the server validates it against contract.json rather than a
-- CHECK constraint, so adding an icon needs no table rebuild.

ALTER TABLE areas ADD COLUMN icon TEXT;
