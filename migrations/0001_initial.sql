CREATE TABLE communities (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    secret_hash TEXT NOT NULL UNIQUE
);

CREATE TABLE quotes (
    community_id TEXT NOT NULL REFERENCES communities (id) ON DELETE CASCADE,
    num INTEGER NOT NULL,
    text TEXT NOT NULL,
    added_by TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (community_id, num)
);

CREATE TABLE community_features (
    community_id TEXT NOT NULL REFERENCES communities (id) ON DELETE CASCADE,
    feature_id TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
    PRIMARY KEY (community_id, feature_id)
);

CREATE TABLE users (
    id INTEGER PRIMARY KEY,
    is_owner INTEGER NOT NULL DEFAULT 0 CHECK (is_owner IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE logins (
    provider TEXT NOT NULL CHECK (provider IN ('twitch', 'discord')),
    provider_user_id TEXT NOT NULL,
    user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    display_name TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    last_login_at TEXT NOT NULL DEFAULT (datetime('now')),
    checked_at TEXT,
    PRIMARY KEY (provider, provider_user_id)
);

CREATE INDEX logins_user_id ON logins (user_id);

CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    expires_at TEXT NOT NULL
);

CREATE TABLE community_roles (
    community_id TEXT NOT NULL REFERENCES communities (id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('admin', 'editor')),
    PRIMARY KEY (community_id, user_id)
);

CREATE TABLE invites (
    token_hash TEXT PRIMARY KEY,
    role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'editor')),
    community_id TEXT REFERENCES communities (id) ON DELETE CASCADE,
    created_by INTEGER REFERENCES users (id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    expires_at TEXT NOT NULL,
    used_by INTEGER REFERENCES users (id) ON DELETE SET NULL,
    used_at TEXT,
    CHECK ((role = 'owner') = (community_id IS NULL))
);
