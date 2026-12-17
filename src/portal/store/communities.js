import { randomSecret, sha256Hex } from '../../crypto.js';
import { SLUG_MAX_LENGTH } from '../slugs.js';
import { pruneUsersWithoutAccess } from './users.js';
import { normaliseText } from '../../shared/normalise-text.js';

export const MAX_NAME_LENGTH = 100;

const NAME_ERROR = `The name must be 1 to ${MAX_NAME_LENGTH} characters.`;
const DUPLICATE_ERROR = 'A community with that name already exists.';

// Returns the cleaned name in NFC form, or null if it is empty or too long.
export function cleanName(value) {
    const name = normaliseText(value);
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

// The most IDs that createCommunity() tries for one name: "base", then "base-2" to "base-99".
const MAX_ID_ATTEMPTS = 99;
// The room that the longest suffix, "-99", needs.
const SUFFIX_LENGTH = String(MAX_ID_ATTEMPTS).length + 1;
const FALLBACK_SLUG = 'community';

// Returns a slug made from a name: lower-case a-z, 0-9, and "-". It is short enough to take a suffix
// from createCommunity() and still be a valid ID.
export function slugFromName(name) {
    const slug = String(name)
        .normalize('NFKD')
        .replace(/\p{M}/gu, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, SLUG_MAX_LENGTH - SUFFIX_LENGTH)
        .replace(/-+$/, '');
    return slug === '' ? FALLBACK_SLUG : slug;
}

// Returns a Set of the IDs that are "base" or start with "base-".
// The base has only a-z, 0-9, and "-", and none of these is special in LIKE.
async function takenIds(db, base) {
    const { results } = await db
        .prepare('SELECT id FROM communities WHERE id = ? OR id LIKE ?')
        .bind(base, `${base}-%`)
        .all();
    return new Set(results.map((row) => row.id));
}

// Returns true if another community has this name, ignoring A-Z case. `exceptId` is a community to skip.
async function nameIsTaken(db, name, exceptId = null) {
    const row = await db
        .prepare('SELECT 1 AS found FROM communities WHERE name = ? COLLATE NOCASE AND id IS NOT ?')
        .bind(name, exceptId)
        .first();
    return row !== null;
}

// Runs the statement and returns its result, or null if the unique index on the name rejects it.
// Another request can add the name after nameIsTaken() ran.
async function runUnlessNameClash(statement) {
    try {
        return await statement.run();
    } catch (error) {
        if (String(error?.message).includes('UNIQUE constraint failed: communities.name')) {
            return null;
        }
        throw error;
    }
}

// Makes the ID from the name. If that ID is taken, for example by "A!" and "A?", it adds "-2", and so on.
// Returns { id, name, secret } or { error }. `name` is the cleaned name. The error is for a bad name or
// for a name that another community has (ignoring A-Z case). The secret cannot be read again, only replaced.
export async function createCommunity(db, name) {
    const cleaned = cleanName(name);
    if (cleaned === null) {
        return { error: NAME_ERROR };
    }
    if (await nameIsTaken(db, cleaned)) {
        return { error: DUPLICATE_ERROR };
    }
    const base = slugFromName(cleaned);
    const taken = await takenIds(db, base);
    const { secret, hash } = await newSecret();
    for (let attempt = 1; attempt <= MAX_ID_ATTEMPTS; attempt++) {
        const id = attempt === 1 ? base : `${base}-${attempt}`;
        if (taken.has(id)) {
            continue;
        }
        // Another request can take the ID after the check above. Then no row is added, and the next ID is tried.
        const result = await runUnlessNameClash(
            db.prepare('INSERT INTO communities (id, name, secret_hash) VALUES (?, ?, ?) ON CONFLICT (id) DO NOTHING')
                .bind(id, cleaned, hash)
        );
        if (result === null) {
            return { error: DUPLICATE_ERROR };
        }
        if (result.meta.changes === 1) {
            return { id, name: cleaned, secret };
        }
    }
    return { error: 'The portal could not make an ID from that name. Try a different name.' };
}

// Returns { name } with the cleaned name, { error } if the name is not valid or another community has it
// (ignoring A-Z case), or { notFound: true } if there is no such community.
export async function renameCommunity(db, id, name) {
    const cleaned = cleanName(name);
    if (cleaned === null) {
        return { error: NAME_ERROR };
    }
    if (await nameIsTaken(db, cleaned, id)) {
        return { error: DUPLICATE_ERROR };
    }
    const result = await runUnlessNameClash(db.prepare('UPDATE communities SET name = ? WHERE id = ?').bind(cleaned, id));
    if (result === null) {
        return { error: DUPLICATE_ERROR };
    }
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
