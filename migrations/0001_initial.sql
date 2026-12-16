-- All timestamps are UTC text from datetime('now'), for example 2026-12-01 09:30:00.

-- One row per community. Only the SHA-256 hash of the secret is stored.
CREATE TABLE communities (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    secret_hash TEXT NOT NULL UNIQUE
);

-- Every table that holds community data must reference communities with ON DELETE CASCADE,
-- so deleting a community deletes its data.
CREATE TABLE quotes (
    community_id TEXT NOT NULL REFERENCES communities (id) ON DELETE CASCADE,
    num INTEGER NOT NULL,
    text TEXT NOT NULL,
    added_by TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (community_id, num)
);

-- Which features a community has turned on. No row means the feature is off.
-- Turning a feature off keeps its data. The feature IDs live in code, so there is no foreign key.
CREATE TABLE community_features (
    community_id TEXT NOT NULL REFERENCES communities (id) ON DELETE CASCADE,
    feature_id TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
    PRIMARY KEY (community_id, feature_id)
);

-- One row per person who signs in to the portal. A person has one or more logins.
-- Owners can do everything.
CREATE TABLE users (
    id INTEGER PRIMARY KEY,
    is_owner INTEGER NOT NULL DEFAULT 0 CHECK (is_owner IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- A Twitch or Discord account that a user signs in with. A login belongs to exactly one user.
CREATE TABLE logins (
    provider TEXT NOT NULL CHECK (provider IN ('twitch', 'discord')),
    provider_user_id TEXT NOT NULL,
    user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    display_name TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    last_login_at TEXT NOT NULL DEFAULT (datetime('now')),
    -- When the display name was last checked against the provider. NULL means never checked.
    checked_at TEXT,
    PRIMARY KEY (provider, provider_user_id)
);

CREATE INDEX logins_user_id ON logins (user_id);

-- Only the SHA-256 hash of the session token is stored.
CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    expires_at TEXT NOT NULL
);

-- One role per user per community. An admin can do everything an editor can.
CREATE TABLE community_roles (
    community_id TEXT NOT NULL REFERENCES communities (id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('admin', 'editor')),
    PRIMARY KEY (community_id, user_id)
);

-- Only the SHA-256 hash of the invite token is stored. Owner invites have no community.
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
