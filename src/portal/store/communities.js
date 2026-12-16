import { randomSecret, sha256Hex } from '../../crypto.js';
import { SLUG_MAX_LENGTH, SLUG_PATTERN } from '../slugs.js';
import { pruneUsersWithoutAccess } from './users.js';

export const MAX_NAME_LENGTH = 100;

const NAME_ERROR = `The name must be 1 to ${MAX_NAME_LENGTH} characters.`;

// Returns the cleaned name, or null if it is empty or too long.
export function cleanName(value) {
    const name = String(value ?? '').replace(/\s+/g, ' ').trim();
    return name !== '' && Array.from(name).length <= MAX_NAME_LENGTH ? name : null;
}

// Returns [{ id, name }] for every community.
export async function listCommunities(db) {
    const { results } = await db.prepare('SELECT id, name FROM communities ORDER BY name COLLATE NOCASE, id').all();
    return results;
}

// Returns the communities this access can open. Owners get all of them.
export async function listCommunitiesFor(db, access) {
    if (access.isOwner) {
        return listCommunities(db);
    }
    const { results } = await db
        .prepare(
            'SELECT c.id, c.name FROM communities c JOIN community_roles r ON r.community_id = c.id ' +
            'WHERE r.user_id = ? ORDER BY c.name COLLATE NOCASE, c.id'
        )
        .bind(access.userId)
        .all();
    return results;
}

// Returns { id, name } or null.
export async function getCommunity(db, id) {
    return db.prepare('SELECT id, name FROM communities WHERE id = ?').bind(id).first();
}

// A new secret is 64 lowercase hex characters. See SECRET_LENGTH in crypto.js.
async function newSecret() {
    const secret = randomSecret();
    return { secret, hash: await sha256Hex(secret) };
}

// Returns { secret } or { error, field }. `field` is 'id' or 'name'. The secret cannot be read again, only replaced.
export async function createCommunity(db, id, name) {
    const cleaned = cleanName(name);
    if (!SLUG_PATTERN.test(id)) {
        return { field: 'id', error: `The ID must be 1 to ${SLUG_MAX_LENGTH} characters: a-z, 0-9, and "-".` };
    }
    if (cleaned === null) {
        return { field: 'name', error: NAME_ERROR };
    }
    if (await getCommunity(db, id)) {
        return { field: 'id', error: 'That ID is already in use.' };
    }
    const { secret, hash } = await newSecret();
    await db
        .prepare('INSERT INTO communities (id, name, secret_hash) VALUES (?, ?, ?)')
        .bind(id, cleaned, hash)
        .run();
    return { secret };
}

// Returns { name } with the cleaned name, { error } if the name is not valid, or { notFound: true }
// if there is no such community.
export async function renameCommunity(db, id, name) {
    const cleaned = cleanName(name);
    if (cleaned === null) {
        return { error: NAME_ERROR };
    }
    const result = await db.prepare('UPDATE communities SET name = ? WHERE id = ?').bind(cleaned, id).run();
    return result.meta.changes === 1 ? { name: cleaned } : { notFound: true };
}

// Returns { secret } or null if the community does not exist.
export async function rotateSecret(db, id) {
    const { secret, hash } = await newSecret();
    const result = await db.prepare('UPDATE communities SET secret_hash = ? WHERE id = ?').bind(hash, id).run();
    return result.meta.changes === 1 ? { secret } : null;
}

// The community's data (quotes, roles, and invites) is deleted with it (ON DELETE CASCADE).
// A user who then has no owner flag and no other community role is deleted, with their unused invites.
export async function deleteCommunity(db, id) {
    await db.batch([
        db.prepare('DELETE FROM communities WHERE id = ?').bind(id),
        ...pruneUsersWithoutAccess(db),
    ]);
}
