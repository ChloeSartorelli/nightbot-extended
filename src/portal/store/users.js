// Users, their logins, what they are allowed to access, and the name refresh queries.
// A user is one person. A user has one or more logins (a Twitch or Discord account).
import { groupByUser } from '../pages/names.jsx';

const LOGIN_COLUMNS = 'provider, provider_user_id, display_name, last_login_at';

function toLogin(row) {
    return {
        provider: row.provider,
        providerUserId: row.provider_user_id,
        displayName: row.display_name,
        lastLoginAt: row.last_login_at,
    };
}

// Returns the user's logins as [{ provider, providerUserId, displayName, lastLoginAt }].
export async function listLogins(db, userId) {
    const { results } = await db
        .prepare(`SELECT ${LOGIN_COLUMNS} FROM logins WHERE user_id = ? ORDER BY provider, provider_user_id`)
        .bind(userId)
        .all();
    return results.map(toLogin);
}

// Returns { userId } or null.
export async function findLogin(db, provider, providerUserId) {
    const row = await db
        .prepare('SELECT user_id FROM logins WHERE provider = ? AND provider_user_id = ?')
        .bind(provider, providerUserId)
        .first();
    return row ? { userId: row.user_id } : null;
}

export const DAY_MS = 24 * 60 * 60 * 1000;
// D1 allows 100 bound parameters in one statement. Two are used for the time and the provider.
const IDS_PER_STATEMENT = 90;

// A time as text in the format of the database, cut to the minute. A cron run starts a few
// seconds into its minute. Without the cut, a login checked at 03:17:09 is not due at 03:17:05
// the next day, and waits one more hour. With the cut, both times are 03:17:00.
export function toDatabaseTime(ms) {
    return new Date(Math.floor(ms / 60000) * 60000).toISOString().slice(0, 19).replace('T', ' ');
}

// Saves the latest name and sign-in time of a login that already exists.
export async function touchLogin(db, provider, providerUserId, displayName) {
    await db
        .prepare(
            "UPDATE logins SET display_name = ?, last_login_at = datetime('now'), checked_at = ? " +
            'WHERE provider = ? AND provider_user_id = ?'
        )
        .bind(displayName, toDatabaseTime(Date.now()), provider, providerUserId)
        .run();
}

// Returns a statement that inserts a login with a name that just came from the provider.
// A login whose name just came from the provider counts as checked. Every insert of a login
// uses this function, so that the rule is in one place (touchLogin does the same for updates).
// With a `userId`, the login is added to that user.
// Without one, the login is added to the user row that the previous statement of the batch
// inserted, and only if that statement added a user (changes() is the number of rows it
// added) and the user has no login yet.
export function prepareFreshLogin(db, provider, { id, displayName }, userId = null) {
    const checkedAt = toDatabaseTime(Date.now());
    if (userId !== null) {
        return db
            .prepare('INSERT INTO logins (provider, provider_user_id, user_id, display_name, checked_at) VALUES (?, ?, ?, ?, ?)')
            .bind(provider, id, userId, displayName, checkedAt);
    }
    return db
        .prepare(
            'INSERT INTO logins (provider, provider_user_id, user_id, display_name, checked_at) ' +
            'SELECT ?, ?, last_insert_rowid(), ?, ? WHERE changes() = 1 ' +
            'AND EXISTS (SELECT 1 FROM users WHERE id = last_insert_rowid()) ' +
            'AND NOT EXISTS (SELECT 1 FROM logins WHERE user_id = last_insert_rowid())'
        )
        .bind(provider, id, displayName, checkedAt);
}

// Adds a login to an existing user. Throws if the login belongs to a user already.
export async function addLogin(db, userId, provider, profile) {
    await prepareFreshLogin(db, provider, profile, userId).run();
}

// Removes one login of a user. Returns false if the user has only this one login, or it is not theirs.
// One statement does the check and the delete, so a user cannot lose their last login.
export async function removeLogin(db, userId, provider, providerUserId) {
    const result = await db
        .prepare(
            'DELETE FROM logins WHERE provider = ? AND provider_user_id = ? AND user_id = ? ' +
            'AND (SELECT COUNT(*) FROM logins WHERE user_id = ?) > 1'
        )
        .bind(provider, providerUserId, userId, userId)
        .run();
    return result.meta.changes === 1;
}

// Returns up to `limit` logins of one provider that are due for a name refresh, as
// [{ providerUserId, displayName }]. A login is due when it was never checked, or was checked
// 24 hours or more before `now` (milliseconds). Never-checked logins come first, then the oldest.
export async function listDueLogins(db, provider, { limit, now }) {
    const { results } = await db
        .prepare(
            'SELECT provider_user_id, display_name FROM logins ' +
            'WHERE provider = ? AND (checked_at IS NULL OR checked_at <= ?) ' +
            'ORDER BY checked_at IS NOT NULL, checked_at, provider_user_id LIMIT ?'
        )
        .bind(provider, toDatabaseTime(now - DAY_MS), limit)
        .all();
    return results.map((row) => ({ providerUserId: row.provider_user_id, displayName: row.display_name }));
}

// Saves the result of a name refresh in one batch, which counts as one D1 query.
// `checkedIds` is a list of provider user IDs to mark as checked at `now`.
// `names` is a Map of provider user ID -> new display name.
// `extraStatements` are other prepared statements to run in the same batch.
export async function saveRefreshResults(db, provider, { checkedIds, names, extraStatements = [] }, now) {
    const statements = [...extraStatements];
    for (const [providerUserId, displayName] of names) {
        statements.push(
            db.prepare(
                'UPDATE logins SET display_name = ? WHERE provider = ? AND provider_user_id = ?'
            ).bind(displayName, provider, providerUserId)
        );
    }
    for (let start = 0; start < checkedIds.length; start += IDS_PER_STATEMENT) {
        const ids = checkedIds.slice(start, start + IDS_PER_STATEMENT);
        const placeholders = ids.map(() => '?').join(', ');
        statements.push(
            db.prepare(`UPDATE logins SET checked_at = ? WHERE provider = ? AND provider_user_id IN (${placeholders})`)
                .bind(toDatabaseTime(now), provider, ...ids)
        );
    }
    if (statements.length > 0) {
        await db.batch(statements);
    }
}

// True if "provider:id" is in OWNER_IDS, for example "twitch:12345,discord:67890".
export function isListedOwner(ownerIds, provider, providerUserId) {
    const listed = String(ownerIds ?? '').split(',').map((entry) => entry.trim());
    return listed.includes(`${provider}:${providerUserId}`);
}

// Creates the first owner from a login that is listed in OWNER_IDS.
// The user row is added only while nobody is an owner. Returns the user ID, or null if an owner exists.
export async function createFirstOwner(db, provider, { id, displayName }) {
    await db.batch([
        db.prepare('INSERT INTO users (is_owner) SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM users WHERE is_owner = 1)'),
        prepareFreshLogin(db, provider, { id, displayName }),
    ]);
    return (await findLogin(db, provider, id))?.userId ?? null;
}

export async function hasOwner(db) {
    return (await db.prepare('SELECT 1 AS found FROM users WHERE is_owner = 1 LIMIT 1').first()) !== null;
}

// Returns { userId, isOwner, roles }. `roles` is a Map of community id -> 'admin' | 'editor'.
export async function loadAccess(db, userId) {
    const user = await db.prepare('SELECT is_owner FROM users WHERE id = ?').bind(userId).first();
    const { results } = await db
        .prepare('SELECT community_id, role FROM community_roles WHERE user_id = ?')
        .bind(userId)
        .all();
    const roles = new Map();
    for (const row of results) {
        roles.set(row.community_id, row.role);
    }
    return { userId, isOwner: user?.is_owner === 1, roles };
}

// Returns every user as { userId, isOwner, logins, roles: [{ communityId, communityName, role }] }.
export async function listUsers(db) {
    const { results: loginRows } = await db
        .prepare(
            'SELECT u.id AS user_id, u.is_owner, l.provider, l.provider_user_id, l.display_name ' +
            'FROM users u JOIN logins l ON l.user_id = u.id ORDER BY u.id, l.provider, l.provider_user_id'
        )
        .all();
    const users = groupByUser(loginRows, (row) => ({ isOwner: row.is_owner === 1, roles: [] }));

    const { results: roleRows } = await db
        .prepare(
            'SELECT r.user_id, r.role, c.id AS community_id, c.name AS community_name ' +
            'FROM community_roles r JOIN communities c ON c.id = r.community_id ' +
            'ORDER BY c.name COLLATE NOCASE, c.id'
        )
        .all();
    const byId = new Map(users.map((user) => [user.userId, user]));
    for (const row of roleRows) {
        byId.get(row.user_id)?.roles.push({
            communityId: row.community_id,
            communityName: row.community_name,
            role: row.role,
        });
    }
    return users;
}

// SQL: users who have no owner flag and no community role.
const WITHOUT_ACCESS =
    'is_owner = 0 AND NOT EXISTS (SELECT 1 FROM community_roles WHERE community_roles.user_id = users.id)';

// Two statements that delete every user who has no owner flag and no community role, and the
// unused invites of those users. Add them to each batch that removes access. The invites go
// first, so that nobody can use an invite from a deleted user. The logins and sessions of a
// deleted user go with it (ON DELETE CASCADE).
export function pruneUsersWithoutAccess(db) {
    return [
        db.prepare(`DELETE FROM invites WHERE used_at IS NULL AND created_by IN (SELECT id FROM users WHERE ${WITHOUT_ACCESS})`),
        db.prepare(`DELETE FROM users WHERE ${WITHOUT_ACCESS}`),
    ];
}

// SQL guard: the user is not the last owner.
const NOT_LAST_OWNER = '(is_owner = 0 OR (SELECT COUNT(*) FROM users WHERE is_owner = 1) > 1)';

// Deletes a user and their unused invites. Returns false if the user does not exist or is the last owner.
export async function deleteUser(db, userId) {
    const results = await db.batch([
        db.prepare(
            'DELETE FROM invites WHERE used_at IS NULL AND created_by = ? ' +
            `AND EXISTS (SELECT 1 FROM users WHERE id = ? AND ${NOT_LAST_OWNER})`
        ).bind(userId, userId),
        db.prepare(`DELETE FROM users WHERE id = ? AND ${NOT_LAST_OWNER}`).bind(userId),
    ]);
    // D1 also counts the rows deleted by ON DELETE CASCADE, so the count can be more than 1.
    return results[1].meta.changes > 0;
}
