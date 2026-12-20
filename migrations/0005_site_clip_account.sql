CREATE TABLE clip_account (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    twitch_user_id TEXT NOT NULL,
    twitch_display_name TEXT NOT NULL,
    token_ciphertext TEXT NOT NULL,
    token_broken INTEGER NOT NULL DEFAULT 0 CHECK (token_broken IN (0, 1))
);

CREATE TABLE clip_connect_links (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL,
    state_hash TEXT
);

ALTER TABLE clip_settings ADD COLUMN forbidden INTEGER NOT NULL DEFAULT 0 CHECK (forbidden IN (0, 1));

DELETE FROM clips;
