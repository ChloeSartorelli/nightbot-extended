// People with roles: community members and owners.
import { groupByUser } from '../pages/names.jsx';
import { pruneUsersWithoutAccess } from './users.js';

// Returns [{ userId, role, isOwner, logins }], sorted by name.
export async function listMembers(db, communityId) {
    const { results } = await db
        .prepare(
            'SELECT u.id AS user_id, u.is_owner, r.role, l.provider, l.provider_user_id, l.display_name ' +
            'FROM community_roles r JOIN users u ON u.id = r.user_id JOIN logins l ON l.user_id = u.id ' +
            'WHERE r.community_id = ? ORDER BY u.id, l.provider, l.provider_user_id'
        )
        .bind(communityId)
        .all();
    const members = groupByUser(results, (row) => ({ role: row.role, isOwner: row.is_owner === 1 }));
    // Admins first, then editors. The sort is stable, so each group stays sorted by name.
    return members.sort((a, b) => a.role.localeCompare(b.role));
}

// Returns 'admin', 'editor', or null.
export async function getMemberRole(db, communityId, userId) {
    return db
        .prepare('SELECT role FROM community_roles WHERE community_id = ? AND user_id = ?')
        .bind(communityId, userId)
        .first('role');
}

// Removes the role, and the invites this user made for the community that are not used yet.
// A user who is then left with no owner flag and no role is deleted.
// Returns false if the user had no role there.
export async function removeMember(db, communityId, userId) {
    if ((await getMemberRole(db, communityId, userId)) === null) {
        return false;
    }
    await db.batch([
        db.prepare('DELETE FROM community_roles WHERE community_id = ? AND user_id = ?').bind(communityId, userId),
        db.prepare('DELETE FROM invites WHERE created_by = ? AND community_id = ? AND used_at IS NULL').bind(userId, communityId),
        ...pruneUsersWithoutAccess(db),
    ]);
    return true;
}

// Returns [{ userId, logins }], sorted by name.
export async function listOwners(db) {
    const { results } = await db
        .prepare(
            'SELECT u.id AS user_id, l.provider, l.provider_user_id, l.display_name ' +
            'FROM users u JOIN logins l ON l.user_id = u.id WHERE u.is_owner = 1 ' +
            'ORDER BY u.id, l.provider, l.provider_user_id'
        )
        .all();
    return groupByUser(results);
}

// Takes away the owner flag, and deletes the invites this user made that are not used yet.
// They keep any community roles. A user left with no role is deleted.
// Returns false if the user is not an owner, or is the last owner.
export async function removeOwner(db, userId) {
    const owner = await db.prepare('SELECT 1 AS found FROM users WHERE id = ? AND is_owner = 1').bind(userId).first();
    if (owner === null) {
        return false;
    }
    const results = await db.batch([
        // One statement checks and changes the flag, so two requests cannot remove the last two owners.
        db.prepare(
            'UPDATE users SET is_owner = 0 WHERE id = ? AND is_owner = 1 ' +
            'AND (SELECT COUNT(*) FROM users WHERE is_owner = 1) > 1'
        ).bind(userId),
        // The invites are deleted only if the flag is really gone, so the last owner keeps theirs.
        db.prepare(
            'DELETE FROM invites WHERE created_by = ? AND used_at IS NULL ' +
            'AND NOT EXISTS (SELECT 1 FROM users WHERE id = ? AND is_owner = 1)'
        ).bind(userId, userId),
        ...pruneUsersWithoutAccess(db),
    ]);
    return results[0].meta.changes === 1;
}
