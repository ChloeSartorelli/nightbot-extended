import { TOKEN_PATTERN, randomToken, sha256Hex } from '../../crypto.js';
import { listLogins } from '../store/users.js';

// The cookie is sent as __Host-session. Hono adds the prefix. See COOKIE_OPTIONS in http.js.
export const SESSION_COOKIE = 'session';
export const SESSION_LIFETIME_DAYS = 30;
export const SESSION_MAX_AGE_SECONDS = SESSION_LIFETIME_DAYS * 24 * 60 * 60;

// Returns the raw token for the cookie. Only its hash is stored.
export async function createSession(db, userId) {
    const token = randomToken();
    await db
        .prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, datetime('now', ?))")
        .bind(await sha256Hex(token), userId, `+${SESSION_LIFETIME_DAYS} days`)
        .run();
    return token;
}

// Returns { id, logins, displayName } or null. `logins` is the user's list of logins.
// `displayName` is the name of the login that signed in last. Use it where one text value is
// needed, such as the "added by" of a quote. Pages show people with personNames().
// An expired session counts as absent. Expired sessions are deleted at the next login.
export async function getSessionUser(db, token) {
    if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) {
        return null;
    }
    const row = await db
        .prepare(
            'SELECT u.id FROM sessions s JOIN users u ON u.id = s.user_id ' +
            "WHERE s.token_hash = ? AND s.expires_at > datetime('now')"
        )
        .bind(await sha256Hex(token))
        .first();
    if (!row) {
        return null;
    }
    const logins = await listLogins(db, row.id);
    let latest = logins[0];
    for (const login of logins) {
        if (login.lastLoginAt > latest.lastLoginAt) {
            latest = login;
        }
    }
    return { id: row.id, logins, displayName: latest?.displayName ?? '' };
}

export async function deleteSession(db, token) {
    if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) {
        return;
    }
    await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256Hex(token)).run();
}

// Ends every session of the user except the one that has this token.
export async function deleteOtherSessions(db, userId, token) {
    await db
        .prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?')
        .bind(userId, await sha256Hex(token))
        .run();
}

export async function purgeExpiredSessions(db) {
    await db.prepare("DELETE FROM sessions WHERE expires_at <= datetime('now')").run();
}
