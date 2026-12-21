-- 0006_lucide_icons: area icons now name the Lucide icon set (contract §2, §3). Map the twelve
-- icons of the original hand-drawn set to their Lucide equivalents; any other value is unchanged.

UPDATE areas SET icon = CASE icon
    WHEN 'home' THEN 'house'
    WHEN 'work' THEN 'briefcase'
    WHEN 'health' THEN 'heart-pulse'
    WHEN 'learn' THEN 'graduation-cap'
    WHEN 'money' THEN 'circle-dollar-sign'
    WHEN 'shop' THEN 'shopping-cart'
    WHEN 'travel' THEN 'plane'
    WHEN 'star' THEN 'star'
    WHEN 'nature' THEN 'leaf'
    WHEN 'code' THEN 'code'
    WHEN 'music' THEN 'eighth-notes'
    WHEN 'family' THEN 'users'
END
WHERE icon IN (
    'home', 'work', 'health', 'learn', 'money', 'shop',
    'travel', 'star', 'nature', 'code', 'music', 'family'
);
