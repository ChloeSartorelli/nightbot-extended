// Test helper: add a community to the test database.

// Secrets of the bot tests, with their SHA-256 hashes worked out once with a separate tool.
// Fixed values check the Worker's hash without repeating its code.
export const SECRET = 'abcdef0123456789'.repeat(4);
export const OTHER_SECRET = 'fedcba9876543210'.repeat(4);
const KNOWN_HASHES = {
    [SECRET]: 'aa23e893b52d03b02bf174650b65a913289dfaa6cce7ec7d48cae141325f7036',
    [OTHER_SECRET]: '7b9d07f2404b102b3c62fede026097c5ab81668f18414abd8ea560cecb008006',
};

// Adds a community. Give SECRET or OTHER_SECRET to make a community that the bot can reach.
// Without a secret, the community gets a hash that no secret has.
// Returns { id, name }, the same shape actions receive.
export async function createCommunity(db, id = 'main', secret = null) {
    const name = `Name of ${id}`;
    const hash = secret === null ? `no-secret-for-${id}` : KNOWN_HASHES[secret];
    if (hash === undefined) {
        throw new Error('createCommunity only knows the secrets exported by this file.');
    }
    await db
        .prepare('INSERT INTO communities (id, name, secret_hash) VALUES (?, ?, ?)')
        .bind(id, name, hash)
        .run();
    return { id, name };
}

// Returns the one-time secret shown in a page, or null.
export function secretFrom(body) {
    return /<pre>([0-9a-f]{64})<\/pre>/.exec(body)?.[1] ?? null;
}

// Returns a community's stored secret hash, with plain SQL.
export function secretHash(db, id) {
    return db.prepare('SELECT secret_hash FROM communities WHERE id = ?').bind(id).first('secret_hash');
}

// Turns a feature on for a community, with plain SQL so tests do not depend on the store.
export async function enableFeature(db, communityId, featureId) {
    await db
        .prepare(
            'INSERT INTO community_features (community_id, feature_id, enabled) VALUES (?, ?, 1) ' +
            'ON CONFLICT (community_id, feature_id) DO UPDATE SET enabled = 1'
        )
        .bind(communityId, featureId)
        .run();
}
