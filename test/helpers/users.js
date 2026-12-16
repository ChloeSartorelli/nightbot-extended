// Test helpers: add users and logins with plain SQL, so tests do not depend on the code under test.

// Creates a user with one login. Returns { id, provider, providerUserId, displayName }.
export async function makeUser(db, provider, providerUserId, displayName, { owner = false } = {}) {
    const { id } = await db
        .prepare('INSERT INTO users (is_owner) VALUES (?) RETURNING id')
        .bind(owner ? 1 : 0)
        .first();
    await addLoginRow(db, id, provider, providerUserId, displayName);
    return { id, provider, providerUserId, displayName };
}

export async function addLoginRow(db, userId, provider, providerUserId, displayName) {
    await db
        .prepare('INSERT INTO logins (provider, provider_user_id, user_id, display_name) VALUES (?, ?, ?, ?)')
        .bind(provider, providerUserId, userId, displayName)
        .run();
}

export async function makeOwner(db, userId) {
    await db.prepare('UPDATE users SET is_owner = 1 WHERE id = ?').bind(userId).run();
}
