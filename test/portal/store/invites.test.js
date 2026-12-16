import { expect, test } from 'vitest';
import { env } from 'cloudflare:workers';
import { createCommunity } from '../../helpers/communities.js';
import { sha256Hex } from '../../../src/crypto.js';
import { findLogin, listLogins, loadAccess } from '../../../src/portal/store/users.js';
import { addLoginRow, makeUser } from '../../helpers/users.js';
import { getMemberRole } from '../../../src/portal/store/members.js';
import {
    acceptInvite,
    createInvite,
    createUserFromInvite,
    findInvite,
    findInviteByHash,
    listPendingInvites,
    revokeInvite,
} from '../../../src/portal/store/invites.js';

async function setup() {
    const db = env.DB;
    await createCommunity(db, 'a');
    await createCommunity(db, 'b');
    const creator = await makeUser(db, 'twitch', '1', 'Creator');
    const guest = await makeUser(db, 'discord', '2', 'Guest');
    return { db, creator, guest };
}

async function invite(db, creator, role, communityId) {
    return createInvite(db, { role, communityId, createdBy: creator.id });
}

async function setInviteTime(db, token, expression) {
    await db
        .prepare(`UPDATE invites SET expires_at = ${expression} WHERE token_hash = ?`)
        .bind(await sha256Hex(token))
        .run();
}

test('createInvite returns a URL-safe token and stores only its hash', async () => {
    const { db, creator } = await setup();
    const token = await invite(db, creator, 'editor', 'a');
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const rows = (await db.prepare('SELECT * FROM invites').all()).results;
    expect(rows.length).toBe(1);
    expect(rows[0].token_hash).toBe(await sha256Hex(token));
    expect(JSON.stringify(rows)).not.toContain(token);
});

test('a new invite is valid and expires in about 7 days', async () => {
    const { db, creator } = await setup();
    const token = await invite(db, creator, 'editor', 'a');
    const found = await findInvite(db, token);
    expect(found).toEqual({ role: 'editor', communityId: 'a', communityName: 'Name of a', status: 'valid' });
    const days = await db
        .prepare("SELECT julianday(expires_at) - julianday('now') AS days FROM invites")
        .first('days');
    expect(days).toBeCloseTo(7, 1);
});

test('an unknown token is not found', async () => {
    const { db } = await setup();
    expect(await findInvite(db, 'x'.repeat(43))).toBe(null);
});

test('accepting an editor invite grants editor and uses up the invite', async () => {
    const { db, creator, guest } = await setup();
    const token = await invite(db, creator, 'editor', 'a');
    expect(await acceptInvite(db, token, guest.id)).toBe('accepted');
    expect(await getMemberRole(db, 'a', guest.id)).toBe('editor');
    expect((await findInvite(db, token)).status).toBe('used');
    expect(await acceptInvite(db, token, guest.id)).toBe('used');
});

test('accepting an owner invite makes the user an owner', async () => {
    const { db, creator, guest } = await setup();
    const token = await invite(db, creator, 'owner', null);
    expect(await acceptInvite(db, token, guest.id)).toBe('accepted');
    expect((await loadAccess(db, guest.id)).isOwner).toBe(true);
});

test('an invite can be used only once, by the first person', async () => {
    const { db, creator, guest } = await setup();
    const other = await makeUser(db, 'twitch', '3', 'Other');
    const token = await invite(db, creator, 'admin', 'a');
    expect(await acceptInvite(db, token, guest.id)).toBe('accepted');
    expect(await acceptInvite(db, token, other.id)).toBe('used');
    expect(await getMemberRole(db, 'a', other.id)).toBe(null);
});

test('an invite cannot be re-used by the same person after they are removed', async () => {
    const { db, creator, guest } = await setup();
    const token = await invite(db, creator, 'editor', 'a');
    await acceptInvite(db, token, guest.id);
    await db.prepare('DELETE FROM community_roles WHERE user_id = ?').bind(guest.id).run();
    expect(await acceptInvite(db, token, guest.id)).toBe('used');
    expect(await getMemberRole(db, 'a', guest.id)).toBe(null);
});

test('an expired invite cannot be accepted', async () => {
    const { db, creator, guest } = await setup();
    const token = await invite(db, creator, 'editor', 'a');
    await setInviteTime(db, token, "datetime('now', '-1 second')");
    expect((await findInvite(db, token)).status).toBe('expired');
    expect(await acceptInvite(db, token, guest.id)).toBe('expired');
    expect(await getMemberRole(db, 'a', guest.id)).toBe(null);
});

test('a revoked invite cannot be accepted', async () => {
    const { db, creator, guest } = await setup();
    const token = await invite(db, creator, 'editor', 'a');
    await revokeInvite(db, await sha256Hex(token));
    expect(await findInvite(db, token)).toBe(null);
    expect(await acceptInvite(db, token, guest.id)).toBe('invalid');
});

test('revokeInvite does not delete an invite that was already used', async () => {
    const { db, creator, guest } = await setup();
    const token = await invite(db, creator, 'editor', 'a');
    await acceptInvite(db, token, guest.id);
    await revokeInvite(db, await sha256Hex(token));
    expect((await findInvite(db, token)).status).toBe('used');
});

test('an editor who accepts an admin invite becomes an admin', async () => {
    const { db, creator, guest } = await setup();
    await db.prepare("INSERT INTO community_roles VALUES ('a', ?, 'editor')").bind(guest.id).run();
    expect(await acceptInvite(db, await invite(db, creator, 'admin', 'a'), guest.id)).toBe('accepted');
    expect(await getMemberRole(db, 'a', guest.id)).toBe('admin');
});

test('an admin who accepts an editor invite stays an admin', async () => {
    const { db, creator, guest } = await setup();
    await db.prepare("INSERT INTO community_roles VALUES ('a', ?, 'admin')").bind(guest.id).run();
    expect(await acceptInvite(db, await invite(db, creator, 'editor', 'a'), guest.id)).toBe('accepted');
    expect(await getMemberRole(db, 'a', guest.id)).toBe('admin');
});

test('accepting an invite does not change roles in other communities', async () => {
    const { db, creator, guest } = await setup();
    await db.prepare("INSERT INTO community_roles VALUES ('b', ?, 'admin')").bind(guest.id).run();
    await acceptInvite(db, await invite(db, creator, 'editor', 'a'), guest.id);
    expect(await getMemberRole(db, 'b', guest.id)).toBe('admin');
    expect(await getMemberRole(db, 'a', guest.id)).toBe('editor');
});

test('findInviteByHash finds an invite by its stored hash', async () => {
    const { db, creator } = await setup();
    const token = await invite(db, creator, 'editor', 'a');
    const hash = await sha256Hex(token);
    expect(await findInviteByHash(db, hash)).toEqual({ tokenHash: hash, role: 'editor', communityId: 'a' });
    expect(await findInviteByHash(db, 'nope')).toBe(null);
});

test('listPendingInvites lists only pending invites for the given scope', async () => {
    const { db, creator, guest } = await setup();
    await invite(db, creator, 'editor', 'a');
    await invite(db, creator, 'admin', 'a');
    await invite(db, creator, 'editor', 'b');
    await invite(db, creator, 'owner', null);
    const used = await invite(db, creator, 'editor', 'a');
    await acceptInvite(db, used, guest.id);
    const expired = await invite(db, creator, 'editor', 'a');
    await setInviteTime(db, expired, "datetime('now', '-1 minute')");

    const forA = await listPendingInvites(db, 'a');
    expect(forA.map((i) => i.role).sort()).toEqual(['admin', 'editor']);
    expect(forA[0].communityName).toBe('Name of a');
    expect(forA[0].createdBy).toEqual([{ provider: 'twitch', providerUserId: '1', displayName: 'Creator' }]);
    expect((await listPendingInvites(db, null)).map((i) => i.role)).toEqual(['owner']);
});

test('deleting the creator keeps the invite, with no creator', async () => {
    const { db, creator } = await setup();
    await invite(db, creator, 'editor', 'a');
    await db.prepare('DELETE FROM users WHERE id = ?').bind(creator.id).run();
    const [pending] = await listPendingInvites(db, 'a');
    expect(pending.createdBy).toBe(null);
});

test('if granting fails, the invite is not marked used', async () => {
    const { db, creator, guest } = await setup();
    const token = await invite(db, creator, 'editor', 'a');
    // Make the grant statement fail inside the batch.
    await db.prepare('DROP TABLE community_roles').run();
    await expect(acceptInvite(db, token, guest.id)).rejects.toThrow(/no such table: community_roles/);
    expect((await findInvite(db, token)).status).toBe('valid');
});

test('listPendingInvites lists every login of the creator', async () => {
    const { db, creator } = await setup();
    await addLoginRow(db, creator.id, 'discord', '9', 'Creator D');
    await invite(db, creator, 'editor', 'a');
    const [pending] = await listPendingInvites(db, 'a');
    expect(pending.createdBy.map((login) => login.displayName)).toEqual(['Creator D', 'Creator']);
});

const NEW_LOGIN = { id: '500', displayName: 'Newcomer' };

test('createUserFromInvite marks the new login as checked now', async () => {
    const { db, creator } = await setup();
    const token = await invite(db, creator, 'editor', 'a');
    await createUserFromInvite(db, token, 'twitch', NEW_LOGIN);
    const row = await db.prepare("SELECT checked_at FROM logins WHERE provider_user_id = '500'").first();
    const age = Date.now() - Date.parse(`${row.checked_at.replace(' ', 'T')}Z`);
    expect(age).toBeGreaterThanOrEqual(0);
    expect(age).toBeLessThan(61_000);
});

test('createUserFromInvite makes a user with the login and the role, and uses up the invite', async () => {
    const { db, creator } = await setup();
    const token = await invite(db, creator, 'editor', 'a');

    const userId = await createUserFromInvite(db, token, 'twitch', NEW_LOGIN);

    expect(typeof userId).toBe('number');
    expect(await findLogin(db, 'twitch', '500')).toEqual({ userId });
    expect((await listLogins(db, userId))[0].displayName).toBe('Newcomer');
    expect(await getMemberRole(db, 'a', userId)).toBe('editor');
    expect((await loadAccess(db, userId)).isOwner).toBe(false);
    expect((await findInvite(db, token)).status).toBe('used');
    const row = await db.prepare('SELECT used_by FROM invites').first();
    expect(row.used_by).toBe(userId);
});

test('createUserFromInvite with an admin invite makes an admin', async () => {
    const { db, creator } = await setup();
    const userId = await createUserFromInvite(db, await invite(db, creator, 'admin', 'b'), 'discord', NEW_LOGIN);
    expect(await getMemberRole(db, 'b', userId)).toBe('admin');
});

test('createUserFromInvite with an owner invite makes an owner with no community role', async () => {
    const { db, creator } = await setup();
    const userId = await createUserFromInvite(db, await invite(db, creator, 'owner', null), 'twitch', NEW_LOGIN);
    const access = await loadAccess(db, userId);
    expect(access.isOwner).toBe(true);
    expect(access.roles.size).toBe(0);
});

test('createUserFromInvite leaves no user behind for an invite that is used, expired, revoked, or unknown', async () => {
    const { db, creator, guest } = await setup();
    const usersBefore = (await db.prepare('SELECT COUNT(*) AS total FROM users').first()).total;
    const used = await invite(db, creator, 'editor', 'a');
    await acceptInvite(db, used, guest.id);
    const expired = await invite(db, creator, 'editor', 'a');
    await setInviteTime(db, expired, "datetime('now', '-1 second')");
    const revoked = await invite(db, creator, 'editor', 'a');
    await revokeInvite(db, await sha256Hex(revoked));

    for (const token of [used, expired, revoked, 'x'.repeat(43)]) {
        expect(await createUserFromInvite(db, token, 'twitch', NEW_LOGIN)).toBe(null);
    }

    expect((await db.prepare('SELECT COUNT(*) AS total FROM users').first()).total).toBe(usersBefore);
    expect(await findLogin(db, 'twitch', '500')).toBe(null);
});

test('createUserFromInvite cannot use an invite twice', async () => {
    const { db, creator } = await setup();
    const token = await invite(db, creator, 'editor', 'a');
    expect(typeof await createUserFromInvite(db, token, 'twitch', NEW_LOGIN)).toBe('number');
    expect(await createUserFromInvite(db, token, 'discord', { id: '501', displayName: 'Second' })).toBe(null);
    expect(await findLogin(db, 'discord', '501')).toBe(null);
});

test('createUserFromInvite rolls everything back if a login exists already', async () => {
    const { db, creator } = await setup();
    const token = await invite(db, creator, 'editor', 'a');
    await makeUser(db, 'twitch', '500', 'Existing');
    const usersBefore = (await db.prepare('SELECT COUNT(*) AS total FROM users').first()).total;
    await expect(createUserFromInvite(db, token, 'twitch', NEW_LOGIN)).rejects.toThrow(/UNIQUE constraint failed: logins\.provider, logins\.provider_user_id/);
    expect((await db.prepare('SELECT COUNT(*) AS total FROM users').first()).total).toBe(usersBefore);
    expect((await findInvite(db, token)).status).toBe('valid');
});
