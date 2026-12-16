import { randomToken, sha256Hex } from '../../crypto.js';
import { findLogin, prepareFreshLogin } from './users.js';

export const INVITE_LIFETIME_DAYS = 7;

// Returns the raw token for the invite link. Only its hash is stored. The invite lasts INVITE_LIFETIME_DAYS.
export async function createInvite(db, { role, communityId, createdBy }) {
    const token = randomToken();
    await db
        .prepare(
            'INSERT INTO invites (token_hash, role, community_id, created_by, expires_at) ' +
            "VALUES (?, ?, ?, ?, datetime('now', ?))"
        )
        .bind(await sha256Hex(token), role, communityId, createdBy, `+${INVITE_LIFETIME_DAYS} days`)
        .run();
    return token;
}

// Returns { role, communityId, communityName, status } or null.
// `status` is 'valid', 'used', or 'expired'.
export async function findInvite(db, token) {
    const row = await db
        .prepare(
            'SELECT i.role, i.community_id, c.name AS community_name, ' +
            'i.used_at IS NOT NULL AS used, i.expires_at <= datetime(\'now\') AS expired ' +
            'FROM invites i LEFT JOIN communities c ON c.id = i.community_id WHERE i.token_hash = ?'
        )
        .bind(await sha256Hex(token))
        .first();
    if (!row) {
        return null;
    }
    let status = 'valid';
    if (row.used) {
        status = 'used';
    } else if (row.expired) {
        status = 'expired';
    }
    return { role: row.role, communityId: row.community_id, communityName: row.community_name, status };
}

// Returns { tokenHash, role, communityId } or null.
export async function findInviteByHash(db, tokenHash) {
    const row = await db
        .prepare('SELECT token_hash, role, community_id FROM invites WHERE token_hash = ?')
        .bind(tokenHash)
        .first();
    return row ? { tokenHash: row.token_hash, role: row.role, communityId: row.community_id } : null;
}

// Pending invites for one community, or for owners when communityId is null.
// Returns [{ tokenHash, role, communityName, createdBy, expiresAt }]. `createdBy` is the
// creator's list of logins, or null if the creator no longer exists.
export async function listPendingInvites(db, communityId) {
    const { results } = await db
        .prepare(
            'SELECT i.token_hash, i.role, c.name AS community_name, i.expires_at, i.created_by AS user_id, ' +
            'l.provider, l.provider_user_id, l.display_name ' +
            'FROM invites i ' +
            'LEFT JOIN communities c ON c.id = i.community_id ' +
            'LEFT JOIN logins l ON l.user_id = i.created_by ' +
            "WHERE i.used_at IS NULL AND i.expires_at > datetime('now') AND i.community_id IS ? " +
            'ORDER BY i.created_at, i.token_hash, l.provider, l.provider_user_id'
        )
        .bind(communityId)
        .all();

    // An invite has one row for each login of its creator.
    const invites = new Map();
    for (const row of results) {
        if (!invites.has(row.token_hash)) {
            invites.set(row.token_hash, {
                tokenHash: row.token_hash,
                role: row.role,
                communityName: row.community_name,
                createdBy: row.user_id === null ? null : [],
                expiresAt: row.expires_at,
            });
        }
        if (row.provider !== null) {
            invites.get(row.token_hash).createdBy.push({
                provider: row.provider,
                providerUserId: row.provider_user_id,
                displayName: row.display_name,
            });
        }
    }
    return [...invites.values()];
}

// Only pending invites can be revoked.
export async function revokeInvite(db, tokenHash) {
    await db.prepare('DELETE FROM invites WHERE token_hash = ? AND used_at IS NULL').bind(tokenHash).run();
}

// Returns 'accepted', 'invalid', 'used', or 'expired'.
// The invite is marked used and the role is granted in one transaction.
// Granting never downgrades: an admin who accepts an editor invite stays an admin.
export async function acceptInvite(db, token, userId) {
    const invite = await findInvite(db, token);
    if (!invite) {
        return 'invalid';
    }
    if (invite.status !== 'valid') {
        return invite.status;
    }

    const tokenHash = await sha256Hex(token);
    const results = await db.batch([
        db.prepare(
            "UPDATE invites SET used_by = ?, used_at = datetime('now') " +
            "WHERE token_hash = ? AND used_at IS NULL AND expires_at > datetime('now')"
        ).bind(userId, tokenHash),
        // The grants run only if this user now holds the invite.
        db.prepare(
            'INSERT INTO community_roles (community_id, user_id, role) ' +
            'SELECT community_id, ?, role FROM invites ' +
            "WHERE token_hash = ? AND used_by = ? AND role IN ('admin', 'editor') " +
            'ON CONFLICT (community_id, user_id) DO UPDATE SET ' +
            "role = CASE WHEN excluded.role = 'admin' THEN 'admin' ELSE community_roles.role END"
        ).bind(userId, tokenHash, userId),
        db.prepare(
            'UPDATE users SET is_owner = 1 WHERE id = ? ' +
            "AND EXISTS (SELECT 1 FROM invites WHERE token_hash = ? AND used_by = ? AND role = 'owner')"
        ).bind(userId, tokenHash, userId),
    ]);
    return results[0].meta.changes === 1 ? 'accepted' : 'used';
}

// Creates a user with a login, and accepts the invite for that user. It is for a person who
// signs in for the first time with an invite.
// Returns the new user ID, or null if the invite is not valid (not found, used, or expired).
// All statements run in one transaction. The user is added only while the invite is valid,
// so an invalid invite leaves nothing behind.
export async function createUserFromInvite(db, token, provider, { id, displayName }) {
    const tokenHash = await sha256Hex(token);
    const validInvite = "token_hash = ? AND used_at IS NULL AND expires_at > datetime('now')";
    // The new user, found through their login.
    const newUser = '(SELECT user_id FROM logins WHERE provider = ? AND provider_user_id = ?)';

    await db.batch([
        // 1. The user. An owner invite makes an owner.
        db.prepare(`INSERT INTO users (is_owner) SELECT role = 'owner' FROM invites WHERE ${validInvite}`)
            .bind(tokenHash),
        // 2. The login, only if step 1 added a user.
        prepareFreshLogin(db, provider, { id, displayName }),
        // 3. Mark the invite as used by the new user.
        db.prepare(
            `UPDATE invites SET used_by = ${newUser}, used_at = datetime('now') WHERE ${validInvite} ` +
            'AND EXISTS (SELECT 1 FROM logins WHERE provider = ? AND provider_user_id = ?)'
        ).bind(provider, id, tokenHash, provider, id),
        // 4. The community role, if the invite has one.
        db.prepare(
            'INSERT INTO community_roles (community_id, user_id, role) ' +
            `SELECT community_id, ${newUser}, role FROM invites ` +
            `WHERE token_hash = ? AND used_by = ${newUser} AND role IN ('admin', 'editor')`
        ).bind(provider, id, tokenHash, provider, id),
    ]);
    return (await findLogin(db, provider, id))?.userId ?? null;
}
