-- 0003_avatars: a person may carry a photo (contract §2, §3). people.avatar holds the square,
-- already-cropped image as a base64 data URL (contract.json → avatar), or null. It syncs like any
-- other column: a patch sets or clears it, and undo patches the previous value back.

ALTER TABLE people ADD COLUMN avatar TEXT CHECK (avatar IS NULL OR avatar GLOB 'data:image/*');
