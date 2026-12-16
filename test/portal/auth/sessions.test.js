import { expect, test } from 'vitest';
import { env } from 'cloudflare:workers';
import { sha256Hex } from '../../../src/crypto.js';
import { createSession, deleteOtherSessions, deleteSession, getSessionUser, purgeExpiredSessions } from '../../../src/portal/auth/sessions.js';
import { addLoginRow, makeUser } from '../../helpers/users.js';

async function setup() {
    const db = env.DB;
    const user = await makeUser(db, 'twitch', '1', 'Night');
    return { db, user };
}

async function expireSession(db, token) {
    await db
        .prepare("UPDATE sessions SET expires_at = datetime('now', '-1 minute') WHERE token_hash = ?")
        .bind(await sha256Hex(token))
        .run();
}

async function sessionCount(db) {
    return (await db.prepare('SELECT COUNT(*) AS total FROM sessions').first()).total;
}

// What getSessionUser returns for a user made by makeUser().
function expected(user) {
    return { id: user.id, displayName: user.displayName, logins: [{ provider: user.provider, providerUserId: user.providerUserId, displayName: user.displayName }] };
}

// getSessionUser also returns the time of the last sign-in of each login. The tests ignore it.
async function sessionUser(db, token) {
    const user = await getSessionUser(db, token);
    if (user) {
        user.logins = user.logins.map(({ lastLoginAt, ...login }) => login);
    }
    return user;
}

test('a new session finds its user and their logins', async () => {
    const { db, user } = await setup();
    const token = await createSession(db, user.id);
    expect(await sessionUser(db, token)).toEqual(expected(user));
});

test('the session user name is the login that signed in last', async () => {
    const { db, user } = await setup();
    await addLoginRow(db, user.id, 'discord', '2', 'Night on Discord');
    await db.prepare("UPDATE logins SET last_login_at = '2000-01-01 00:00:00' WHERE provider = 'twitch'").run();
    const token = await createSession(db, user.id);
    const found = await getSessionUser(db, token);
    expect(found.displayName).toBe('Night on Discord');
    expect(found.logins.map((login) => login.provider)).toEqual(['discord', 'twitch']);
});

test('a session lasts about 30 days', async () => {
    const { db, user } = await setup();
    await createSession(db, user.id);
    const days = await db.prepare("SELECT julianday(expires_at) - julianday('now') AS days FROM sessions").first('days');
    expect(days).toBeCloseTo(30, 1);
});

test('only the hash of the token is stored', async () => {
    const { db, user } = await setup();
    const token = await createSession(db, user.id);
    const { results } = await db.prepare('SELECT * FROM sessions').all();
    expect(results.length).toBe(1);
    expect(results[0].token_hash).toBe(await sha256Hex(token));
    expect(JSON.stringify(results)).not.toContain(token);
});

test('tokens are random and URL-safe', async () => {
    const { db, user } = await setup();
    const first = await createSession(db, user.id);
    const second = await createSession(db, user.id);
    expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(first).not.toBe(second);
});

test('unknown, malformed, and missing tokens find nobody', async () => {
    const { db, user } = await setup();
    await createSession(db, user.id);
    for (const token of ['x'.repeat(43), 'short', '', undefined, null]) {
        expect(await getSessionUser(db, token), String(token)).toBe(null);
    }
});

test('an expired session counts as absent', async () => {
    const { db, user } = await setup();
    const token = await createSession(db, user.id);
    await expireSession(db, token);
    expect(await getSessionUser(db, token)).toBe(null);
});

test('deleteSession removes only that session', async () => {
    const { db, user } = await setup();
    const first = await createSession(db, user.id);
    const second = await createSession(db, user.id);
    await deleteSession(db, first);
    expect(await getSessionUser(db, first)).toBe(null);
    expect(await sessionUser(db, second)).toEqual(expected(user));
});

test('deleteSession with no token does nothing', async () => {
    const { db } = await setup();
    await expect(deleteSession(db, undefined)).resolves.toBeUndefined();
});

test('deleteOtherSessions ends every session of that user except the one kept', async () => {
    const { db, user } = await setup();
    const other = await makeUser(db, 'twitch', '2', 'Other');
    const kept = await createSession(db, user.id);
    const ended = await createSession(db, user.id);
    const otherUser = await createSession(db, other.id);

    await deleteOtherSessions(db, user.id, kept);

    expect(await sessionUser(db, kept)).not.toBe(null);
    expect(await sessionUser(db, ended)).toBe(null);
    expect(await sessionUser(db, otherUser)).not.toBe(null);
});

test('purgeExpiredSessions removes only expired sessions', async () => {
    const { db, user } = await setup();
    const old = await createSession(db, user.id);
    const current = await createSession(db, user.id);
    await expireSession(db, old);
    await purgeExpiredSessions(db);
    expect(await sessionCount(db)).toBe(1);
    expect(await sessionUser(db, current)).toEqual(expected(user));
});

test('deleting a user deletes their sessions', async () => {
    const { db, user } = await setup();
    await createSession(db, user.id);
    await db.prepare('DELETE FROM users WHERE id = ?').bind(user.id).run();
    expect(await sessionCount(db)).toBe(0);
});
