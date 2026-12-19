CREATE TABLE clip_settings (
    community_id TEXT PRIMARY KEY REFERENCES communities (id) ON DELETE CASCADE,
    duration INTEGER NOT NULL DEFAULT 30 CHECK (duration BETWEEN 5 AND 60),
    viewer_titles INTEGER NOT NULL DEFAULT 1 CHECK (viewer_titles IN (0, 1)),
    twitch_user_id TEXT,
    twitch_display_name TEXT,
    token_ciphertext TEXT,
    token_problem TEXT CHECK (token_problem IN ('token', 'forbidden')),
    checked_at TEXT,
    CHECK (
        (twitch_user_id IS NULL AND twitch_display_name IS NULL AND token_ciphertext IS NULL AND checked_at IS NULL)
        OR (twitch_user_id IS NOT NULL AND twitch_display_name IS NOT NULL AND token_ciphertext IS NOT NULL AND checked_at IS NOT NULL)
    ),
    CHECK (token_problem IS NULL OR token_ciphertext IS NOT NULL)
);

CREATE TABLE clips (
    community_id TEXT NOT NULL REFERENCES communities (id) ON DELETE CASCADE,
    clip_id TEXT NOT NULL,
    edit_url TEXT,
    title TEXT,
    requested_by TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (community_id, clip_id)
);

CREATE INDEX clips_created_at ON clips (created_at);
