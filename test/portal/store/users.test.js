import { describe, expect, test } from 'vitest';
import { env } from 'cloudflare:workers';
import { createCommunity } from '../../helpers/communities.js';
import { addLoginRow, makeOwner, makeUser } from '../../helpers/users.js';
import { insertInvite, inviteState } from '../../helpers/invites.js';
import {
    addLogin,
    createFirstOwner,
    deleteUser,
    findLogin,
    hasOwner,
    isListedOwner,
    listDueLogins,
    listLogins,
    listUsers,
    loadAccess,
    removeLogin,
    saveRefreshResults,
    touchLogin,
} from '../../../src/portal/store/users.js';

async function count(db, table) {
    return (await db.prepare(`SELECT COUNT(*) AS total FROM ${table}`).first()).total;
}

test('findLogin returns the user who owns a login', async () => {
    const db = env.DB;
    const user = await makeUser(db, 'discord', '42', 'Night');
    expect(await findLogin(db, 'discord', '42')).toEqual({ userId: user.id });
    expect(await findLogin(db, 'twitch', '42')).toBe(null);
    expect(await findLogin(db, 'discord', '43')).toBe(null);
});

// Asserts that a database time is within a minute of now (it is cut to the minute, so it is never ahead).
function expectCheckedJustNow(checkedAt) {
    const age = Date.now() - Date.parse(`${checkedAt.replace(' ', 'T')}Z`);
    expect(age).toBeGreaterThanOrEqual(0);
    expect(age).toBeLessThan(60_000 + 1000);
}

test('touchLogin updates the display name and last sign-in time of that login only', async () => {
    const db = env.DB;
    const user = await makeUser(db, 'twitch', '1', 'Old name');
    await addLoginRow(db, user.id, 'discord', '2', 'Other');
    await db.prepare("UPDATE logins SET last_login_at = '2000-01-01 00:00:00'").run();

    await touchLogin(db, 'twitch', '1', 'New name');

    const logins = await listLogins(db, user.id);
    const discord = logins.find((login) => login.provider === 'discord');
    const twitch = logins.find((login) => login.provider === 'twitch');
    expect(twitch.displayName).toBe('New name');
    expect(twitch.lastLoginAt).not.toBe('2000-01-01 00:00:00');
    expect(discord.displayName).toBe('Other');
    expect(discord.lastLoginAt).toBe('2000-01-01 00:00:00');
});

test('touchLogin marks the login as checked, to the minute, and leaves other logins alone', async () => {
    const db = env.DB;
    const user = await makeUser(db, 'twitch', '1', 'Old name');
    await addLoginRow(db, user.id, 'discord', '2', 'Other');

    await touchLogin(db, 'twitch', '1', 'New name');

    const { results } = await db.prepare('SELECT provider, checked_at FROM logins ORDER BY provider').all();
    const [discord, twitch] = results;
    expect(discord.checked_at).toBe(null);
    expect(twitch.checked_at).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:00$/);
    expectCheckedJustNow(twitch.checked_at);
});

test('addLogin marks the new login as checked just now', async () => {
    const db = env.DB;
    const user = await makeUser(db, 'twitch', '1', 'A');
    await addLogin(db, user.id, 'discord', { id: '3', displayName: 'A on Discord' });
    const row = await db.prepare("SELECT checked_at FROM logins WHERE provider = 'discord'").first();
    expectCheckedJustNow(row.checked_at);
});

test('createFirstOwner marks the new login as checked just now', async () => {
    const db = env.DB;
    await createFirstOwner(db, 'twitch', { id: '9', displayName: 'Boss' });
    const row = await db.prepare("SELECT checked_at FROM logins WHERE provider_user_id = '9'").first();
    expectCheckedJustNow(row.checked_at);
});

test('addLogin adds a login to a user, and refuses a login that exists', async () => {
    const db = env.DB;
    const user = await makeUser(db, 'twitch', '1', 'A');
    const other = await makeUser(db, 'discord', '2', 'B');
    await addLogin(db, user.id, 'discord', { id: '3', displayName: 'A on Discord' });
    expect((await listLogins(db, user.id)).length).toBe(2);
    await expect(addLogin(db, user.id, 'discord', { id: '2', displayName: 'Taken' })).rejects.toThrow(/UNIQUE constraint failed: logins\.provider, logins\.provider_user_id/);
    expect((await listLogins(db, other.id)).length).toBe(1);
});

test('removeLogin removes one login, but never the last one', async () => {
    const db = env.DB;
    const user = await makeUser(db, 'twitch', '1', 'A');
    await addLoginRow(db, user.id, 'discord', '2', 'B');
    expect(await removeLogin(db, user.id, 'discord', '2')).toBe(true);
    expect(await removeLogin(db, user.id, 'twitch', '1')).toBe(false);
    expect((await listLogins(db, user.id)).map((login) => login.provider)).toEqual(['twitch']);
});

test('removeLogin cannot remove the login of another user', async () => {
    const db = env.DB;
    const user = await makeUser(db, 'twitch', '1', 'A');
    await addLoginRow(db, user.id, 'discord', '2', 'A2');
    const other = await makeUser(db, 'twitch', '3', 'B');
    await addLoginRow(db, other.id, 'discord', '4', 'B2');
    expect(await removeLogin(db, user.id, 'discord', '4')).toBe(false);
    expect(await count(db, 'logins')).toBe(4);
});

test('isListedOwner matches whole "provider:id" entries', () => {
    expect(isListedOwner('discord:1, twitch:12345 ,twitch:9', 'twitch', '12345')).toBe(true);
    for (const ownerIds of ['', undefined, 'discord:12345', 'twitch:1234', 'twitch:123456', 'twitch12345', 'twitch:12345x']) {
        expect(isListedOwner(ownerIds, 'twitch', '12345'), String(ownerIds)).toBe(false);
    }
});

test('createFirstOwner creates an owner with the login', async () => {
    const db = env.DB;
    const userId = await createFirstOwner(db, 'twitch', { id: '5', displayName: 'Boss' });
    expect(typeof userId).toBe('number');
    expect((await loadAccess(db, userId)).isOwner).toBe(true);
    expect((await findLogin(db, 'twitch', '5'))).toEqual({ userId });
    expect((await listLogins(db, userId))[0].displayName).toBe('Boss');
});

test('createFirstOwner leaves nothing behind once an owner exists', async () => {
    const db = env.DB;
    await makeUser(db, 'twitch', '1', 'Owner', { owner: true });
    expect(await createFirstOwner(db, 'twitch', { id: '5', displayName: 'Late' })).toBe(null);
    expect(await count(db, 'users')).toBe(1);
    expect(await count(db, 'logins')).toBe(1);
});

test('hasOwner is true only when a user has the owner flag', async () => {
    const db = env.DB;
    expect(await hasOwner(db)).toBe(false);
    await makeUser(db, 'twitch', '1', 'Member');
    expect(await hasOwner(db)).toBe(false);
    await makeUser(db, 'twitch', '2', 'Boss', { owner: true });
    expect(await hasOwner(db)).toBe(true);
});

test('loadAccess returns owner status and community roles', async () => {
    const db = env.DB;
    const user = await makeUser(db, 'twitch', '1', 'Night');
    await createCommunity(db, 'a');
    await createCommunity(db, 'b');
    await db.prepare("INSERT INTO community_roles VALUES ('a', ?, 'admin')").bind(user.id).run();
    await db.prepare("INSERT INTO community_roles VALUES ('b', ?, 'editor')").bind(user.id).run();

    const access = await loadAccess(db, user.id);
    expect(access.userId).toBe(user.id);
    expect(access.isOwner).toBe(false);
    expect([...access.roles]).toEqual([['a', 'admin'], ['b', 'editor']]);
});

test('loadAccess for a user with nothing returns no roles', async () => {
    const db = env.DB;
    const user = await makeUser(db, 'twitch', '1', 'Night');
    const access = await loadAccess(db, user.id);
    expect(access.isOwner).toBe(false);
    expect(access.roles.size).toBe(0);
});

test('loadAccess reads the owner flag', async () => {
    const db = env.DB;
    const user = await makeUser(db, 'twitch', '1', 'Night');
    await makeOwner(db, user.id);
    expect((await loadAccess(db, user.id)).isOwner).toBe(true);
});

test('listUsers returns every user with logins, owner flag, and community roles', async () => {
    const db = env.DB;
    await createCommunity(db, 'a');
    const boss = await makeUser(db, 'twitch', '1', 'Boss', { owner: true });
    await addLoginRow(db, boss.id, 'discord', '2', 'Boss D');
    const editor = await makeUser(db, 'twitch', '3', 'Amy');
    await db.prepare("INSERT INTO community_roles VALUES ('a', ?, 'editor')").bind(editor.id).run();

    const users = await listUsers(db);

    expect(users.map((user) => user.logins.map((login) => login.displayName))).toEqual([['Amy'], ['Boss D', 'Boss']]);
    expect(users.map((user) => user.isOwner)).toEqual([false, true]);
    expect(users[0].roles).toEqual([{ communityId: 'a', communityName: 'Name of a', role: 'editor' }]);
    expect(users[1].roles).toEqual([]);
});

test('deleteUser deletes the user, their logins, sessions, and unused invites', async () => {
    const db = env.DB;
    await createCommunity(db, 'a');
    await makeUser(db, 'twitch', '9', 'Boss', { owner: true });
    const user = await makeUser(db, 'twitch', '1', 'Amy');
    await db.prepare("INSERT INTO community_roles VALUES ('a', ?, 'admin')").bind(user.id).run();
    await db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ('s', ?, '2999-01-01 00:00:00')").bind(user.id).run();
    const token = (await insertInvite(db, { role: 'editor', communityId: 'a', createdBy: user.id })).hash;

    expect(await deleteUser(db, user.id)).toBe(true);

    expect(await findLogin(db, 'twitch', '1')).toBe(null);
    expect(await count(db, 'sessions')).toBe(0);
    expect(await count(db, 'community_roles')).toBe(0);
    expect(await inviteState(db, token)).toBe(null);
});

test('deleteUser never deletes the last owner, and keeps their invites', async () => {
    const db = env.DB;
    const only = await makeUser(db, 'twitch', '1', 'Only', { owner: true });
    const token = (await insertInvite(db, { role: 'owner', communityId: null, createdBy: only.id })).hash;
    expect(await deleteUser(db, only.id)).toBe(false);
    expect(await count(db, 'users')).toBe(1);
    expect(await inviteState(db, token)).toBe('unused');
});

test('deleteUser can delete an owner when another owner remains', async () => {
    const db = env.DB;
    const first = await makeUser(db, 'twitch', '1', 'One', { owner: true });
    await makeUser(db, 'twitch', '2', 'Two', { owner: true });
    expect(await deleteUser(db, first.id)).toBe(true);
    expect(await count(db, 'users')).toBe(1);
});

test('deleteUser returns false for a user who does not exist', async () => {
    expect(await deleteUser(env.DB, 12345)).toBe(false);
});

describe('listDueLogins', () => {
    const NOW = Date.UTC(2030, 0, 2, 6, 0, 0);

    async function addLogins(db, provider, times) {
        for (const [id, time] of Object.entries(times)) {
            const user = await makeUser(db, provider, id, `Name ${id}`);
            await db.prepare('UPDATE logins SET checked_at = ? WHERE user_id = ?').bind(time, user.id).run();
        }
    }

    test('lists never-checked logins first, then the oldest, and skips recent ones', async () => {
        const db = env.DB;
        await addLogins(db, 'twitch', { 1: '2030-01-01 05:00:00', 2: '2029-12-31 00:00:00', 3: null, 4: '2030-01-01 06:00:00', 5: '2030-01-01 06:01:00' });
        const due = await listDueLogins(db, 'twitch', { limit: 10, now: NOW });
        // Login 4 was checked exactly 24 hours ago, so it is due. Login 5 was checked a minute after that.
        expect(due.map((login) => login.providerUserId)).toEqual(['3', '2', '1', '4']);
        expect(due[0].displayName).toBe('Name 3');
    });

    test('uses the ID to order logins that have the same time', async () => {
        const db = env.DB;
        await addLogins(db, 'twitch', { 20: null, 3: null, 100: null });
        expect((await listDueLogins(db, 'twitch', { limit: 10, now: NOW })).map((login) => login.providerUserId)).toEqual(['100', '20', '3']);
    });

    // The minute cut: a login saved at :09 is due at :05 the next day, because both are cut to :00.
    test('a login saved at 9 seconds is due 24 hours later at 5 seconds', async () => {
        const db = env.DB;
        await makeUser(db, 'twitch', '1', 'N');
        const saved = Date.UTC(2030, 0, 1, 3, 17, 9);
        await saveRefreshResults(db, 'twitch', { checkedIds: ['1'], names: new Map() }, saved);
        const due = await listDueLogins(db, 'twitch', { limit: 10, now: Date.UTC(2030, 0, 2, 3, 17, 5) });
        expect(due.map((login) => login.providerUserId)).toEqual(['1']);
    });

    test('a login saved at 3:17 is not due at 23 hours 59 minutes later', async () => {
        const db = env.DB;
        await makeUser(db, 'twitch', '1', 'N');
        await saveRefreshResults(db, 'twitch', { checkedIds: ['1'], names: new Map() }, Date.UTC(2030, 0, 1, 3, 17, 9));
        const due = await listDueLogins(db, 'twitch', { limit: 10, now: Date.UTC(2030, 0, 2, 3, 16, 9) });
        expect(due).toEqual([]);
    });

    test('stops at the limit', async () => {
        const db = env.DB;
        await addLogins(db, 'twitch', { 1: null, 2: null, 3: null });
        expect((await listDueLogins(db, 'twitch', { limit: 2, now: NOW })).length).toBe(2);
    });

    test('lists one provider only', async () => {
        const db = env.DB;
        await addLogins(db, 'twitch', { 1: null });
        await addLogins(db, 'discord', { 2: null });
        expect((await listDueLogins(db, 'discord', { limit: 10, now: NOW })).map((login) => login.providerUserId)).toEqual(['2']);
    });
});

describe('saveRefreshResults', () => {
    const NOW = Date.UTC(2030, 0, 2, 6, 0, 40);

    test('renames logins and marks logins as checked, to the minute', async () => {
        const db = env.DB;
        await makeUser(db, 'twitch', '1', 'Old');
        await makeUser(db, 'twitch', '2', 'Other');
        await saveRefreshResults(db, 'twitch', { checkedIds: ['1'], names: new Map([['1', 'New']]) }, NOW);
        const { results } = await db.prepare('SELECT provider_user_id, display_name, checked_at FROM logins ORDER BY provider_user_id').all();
        expect(results.map((row) => ({ ...row }))).toEqual([
            { provider_user_id: '1', display_name: 'New', checked_at: '2030-01-02 06:00:00' },
            { provider_user_id: '2', display_name: 'Other', checked_at: null },
        ]);
    });

    test('runs the extra statements in the same batch', async () => {
        const db = env.DB;
        await makeUser(db, 'twitch', '1', 'Old');
        let batches = 0;
        const countingDb = { prepare: (sql) => db.prepare(sql), batch: (statements) => { batches++; return db.batch(statements); } };
        const extra = db.prepare("UPDATE logins SET display_name = 'Extra' WHERE provider = 'discord'");
        await saveRefreshResults(countingDb, 'twitch', { checkedIds: ['1'], names: new Map(), extraStatements: [extra] }, NOW);
        expect(batches).toBe(1);
    });

    test('runs only the extra statements when nothing else is saved', async () => {
        const db = env.DB;
        await makeUser(db, 'discord', '5', 'Old');
        const extra = db.prepare("UPDATE logins SET display_name = 'Extra' WHERE provider = 'discord'");
        await saveRefreshResults(db, 'twitch', { checkedIds: [], names: new Map(), extraStatements: [extra] }, NOW);
        expect((await db.prepare("SELECT display_name FROM logins WHERE provider = 'discord'").first()).display_name).toBe('Extra');
    });

    test('marks hundreds of logins in one batch', async () => {
        const db = env.DB;
        const ids = Array.from({ length: 250 }, (_, index) => String(1000 + index));
        for (let start = 0; start < ids.length; start += 50) {
            const statements = [];
            for (const id of ids.slice(start, start + 50)) {
                statements.push(db.prepare('INSERT INTO users DEFAULT VALUES'));
                statements.push(db.prepare("INSERT INTO logins (provider, provider_user_id, user_id, display_name) VALUES ('twitch', ?, last_insert_rowid(), 'N')").bind(id));
            }
            await db.batch(statements);
        }
        let batches = 0;
        const countingDb = { prepare: (sql) => db.prepare(sql), batch: (statements) => { batches++; return db.batch(statements); } };
        await saveRefreshResults(countingDb, 'twitch', { checkedIds: ids, names: new Map() }, NOW);
        expect(batches).toBe(1);
        expect((await db.prepare('SELECT COUNT(*) AS total FROM logins WHERE checked_at IS NOT NULL').first()).total).toBe(250);
    });

    test('does not use the database when there is nothing to save', async () => {
        const db = { batch() { throw new Error('should not be called'); }, prepare() { throw new Error('should not be called'); } };
        await expect(saveRefreshResults(db, 'twitch', { checkedIds: [], names: new Map() }, NOW)).resolves.toBeUndefined();
    });

    test('does not change logins of another provider that have the same ID', async () => {
        const db = env.DB;
        await makeUser(db, 'twitch', '1', 'T');
        await makeUser(db, 'discord', '1', 'D');
        await saveRefreshResults(db, 'discord', { checkedIds: ['1'], names: new Map([['1', 'D2']]) }, NOW);
        const { results } = await db.prepare('SELECT provider, display_name, checked_at IS NOT NULL AS checked FROM logins ORDER BY provider').all();
        expect(results.map((row) => ({ ...row }))).toEqual([
            { provider: 'discord', display_name: 'D2', checked: 1 },
            { provider: 'twitch', display_name: 'T', checked: 0 },
        ]);
    });
});
