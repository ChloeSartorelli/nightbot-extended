CREATE TABLE clip_settings_new (
    community_id TEXT PRIMARY KEY REFERENCES communities (id) ON DELETE CASCADE,
    duration INTEGER NOT NULL DEFAULT 30 CHECK (duration BETWEEN 5 AND 60),
    viewer_titles INTEGER NOT NULL DEFAULT 1 CHECK (viewer_titles IN (0, 1)),
    forbidden INTEGER NOT NULL DEFAULT 0 CHECK (forbidden IN (0, 1))
);

INSERT INTO clip_settings_new (community_id, duration, viewer_titles, forbidden)
SELECT community_id, duration, viewer_titles, forbidden FROM clip_settings;

DROP TABLE clip_settings;

ALTER TABLE clip_settings_new RENAME TO clip_settings;
