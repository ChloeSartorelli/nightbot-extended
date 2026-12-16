import { expect, test } from 'vitest';
import { env } from 'cloudflare:workers';
import { createCommunity } from '../../helpers/communities.js';
import { addLoginRow, makeUser } from '../../helpers/users.js';
import { insertInvite, inviteState } from '../../helpers/invites.js';
import { getMemberRole, listMembers, listOwners, removeMember, removeOwner } from '../../../src/portal/store/members.js';

async function setup() {
    const db = env.DB;
    await createCommunity(db, 'a');
    await createCommunity(db, 'b');
    return db;
}

async function addUser(db, name, { owner = false, roles = {} } = {}) {
    const user = await makeUser(db, 'twitch', name, name, { owner });
    for (const [communityId, role] of Object.entries(roles)) {
        await db.prepare('INSERT INTO community_roles VALUES (?, ?, ?)').bind(communityId, user.id, role).run();
    }
    return user;
}

test('listMembers returns the members of one community with display names and roles', async () => {
    const db = await setup();
    await addUser(db, 'Zed', { roles: { a: 'editor' } });
    await addUser(db, 'Amy', { roles: { a: 'admin' } });
    await addUser(db, 'Other', { roles: { b: 'admin' } });
    const members = await listMembers(db, 'a');
    expect(members.map((m) => [m.logins[0].displayName, m.role])).toEqual([['Amy', 'admin'], ['Zed', 'editor']]);
});

test('getMemberRole returns the role or null', async () => {
    const db = await setup();
    const user = await addUser(db, 'Amy', { roles: { a: 'editor' } });
    expect(await getMemberRole(db, 'a', user.id)).toBe('editor');
    expect(await getMemberRole(db, 'b', user.id)).toBe(null);
});

test('removeMember removes the role in that community only', async () => {
    const db = await setup();
    const user = await addUser(db, 'Amy', { roles: { a: 'editor', b: 'editor' } });
    await removeMember(db, 'a', user.id);
    expect(await getMemberRole(db, 'a', user.id)).toBe(null);
    expect(await getMemberRole(db, 'b', user.id)).toBe('editor');
});

test('listOwners returns owners only', async () => {
    const db = await setup();
    await addUser(db, 'Boss', { owner: true });
    await addUser(db, 'Editor', { roles: { a: 'editor' } });
    expect((await listOwners(db)).map((o) => o.logins[0].displayName)).toEqual(['Boss']);
});

test('removeOwner removes an owner when another remains', async () => {
    const db = await setup();
    const first = await addUser(db, 'One', { owner: true });
    await addUser(db, 'Two', { owner: true });
    expect(await removeOwner(db, first.id)).toBe(true);
    expect((await listOwners(db)).map((o) => o.logins[0].displayName)).toEqual(['Two']);
});

test('removeOwner never removes the last owner', async () => {
    const db = await setup();
    const only = await addUser(db, 'Only', { owner: true });
    expect(await removeOwner(db, only.id)).toBe(false);
    expect((await listOwners(db)).length).toBe(1);
});

test('removeOwner returns false for someone who is not an owner', async () => {
    const db = await setup();
    await addUser(db, 'Boss', { owner: true });
    const other = await addUser(db, 'Other');
    expect(await removeOwner(db, other.id)).toBe(false);
    expect((await listOwners(db)).length).toBe(1);
});

async function inviteCount(db, where = '1 = 1', ...values) {
    return (await db.prepare(`SELECT COUNT(*) AS total FROM invites WHERE ${where}`).bind(...values).first()).total;
}

test('removeOwner deletes the unused invites that owner made, and no one else\'s', async () => {
    const db = await setup();
    const first = await addUser(db, 'One', { owner: true });
    const second = await addUser(db, 'Two', { owner: true });
    const gone = (await insertInvite(db, { role: 'owner', communityId: null, createdBy: first.id })).hash;
    const goneToo = (await insertInvite(db, { role: 'editor', communityId: 'a', createdBy: first.id })).hash;
    const kept = (await insertInvite(db, { role: 'owner', communityId: null, createdBy: second.id })).hash;
    const used = (await insertInvite(db, { role: 'editor', communityId: 'a', createdBy: first.id })).hash;
    await db
        .prepare("UPDATE invites SET used_by = ?, used_at = datetime('now') WHERE token_hash = ?")
        .bind(second.id, used)
        .run();

    expect(await removeOwner(db, first.id)).toBe(true);

    expect(await inviteState(db, gone)).toBe(null);
    expect(await inviteState(db, goneToo)).toBe(null);
    expect(await inviteState(db, kept)).toBe('unused');
    expect(await inviteState(db, used)).toBe('used');
});

test('a failed removeOwner (last owner) keeps their invites', async () => {
    const db = await setup();
    const only = await addUser(db, 'Only', { owner: true });
    const token = (await insertInvite(db, { role: 'owner', communityId: null, createdBy: only.id })).hash;
    expect(await removeOwner(db, only.id)).toBe(false);
    expect(await inviteState(db, token)).toBe('unused');
});

test('removeOwner for a non-owner deletes nothing', async () => {
    const db = await setup();
    await addUser(db, 'Boss', { owner: true });
    const admin = await addUser(db, 'Admin', { roles: { a: 'admin' } });
    const token = (await insertInvite(db, { role: 'editor', communityId: 'a', createdBy: admin.id })).hash;
    expect(await removeOwner(db, admin.id)).toBe(false);
    expect(await inviteState(db, token)).toBe('unused');
});

test('removeMember deletes that user\'s unused invites for that community only', async () => {
    const db = await setup();
    const admin = await addUser(db, 'Admin', { roles: { a: 'admin', b: 'admin' } });
    const other = await addUser(db, 'Other', { roles: { a: 'admin' } });
    const inA = (await insertInvite(db, { role: 'editor', communityId: 'a', createdBy: admin.id })).hash;
    const inB = (await insertInvite(db, { role: 'editor', communityId: 'b', createdBy: admin.id })).hash;
    const othersInA = (await insertInvite(db, { role: 'editor', communityId: 'a', createdBy: other.id })).hash;

    expect(await removeMember(db, 'a', admin.id)).toBe(true);

    expect(await inviteState(db, inA)).toBe(null);
    expect(await inviteState(db, inB)).toBe('unused');
    expect(await inviteState(db, othersInA)).toBe('unused');
    expect(await getMemberRole(db, 'b', admin.id)).toBe('admin');
});

test('removeMember for someone with no role deletes nothing', async () => {
    const db = await setup();
    const boss = await addUser(db, 'Boss', { owner: true });
    const token = (await insertInvite(db, { role: 'editor', communityId: 'a', createdBy: boss.id })).hash;
    expect(await removeMember(db, 'a', boss.id)).toBe(false);
    expect(await inviteState(db, token)).toBe('unused');
    expect(await inviteCount(db)).toBe(1);
});

test('listMembers and listOwners include every login of a person', async () => {
    const db = await setup();
    const user = await addUser(db, 'Amy', { owner: true, roles: { a: 'admin' } });
    await addLoginRow(db, user.id, 'discord', '77', 'Amy D');
    for (const person of [(await listMembers(db, 'a'))[0], (await listOwners(db))[0]]) {
        expect(person.userId).toBe(user.id);
        expect(person.logins.map((login) => [login.provider, login.providerUserId, login.displayName])).toEqual([['discord', '77', 'Amy D'], ['twitch', 'Amy', 'Amy']]);
    }
});

async function userCount(db, id) {
    return (await db.prepare('SELECT COUNT(*) AS total FROM users WHERE id = ?').bind(id).first()).total;
}

test('removeMember deletes a user who is then left with no owner flag and no role', async () => {
    const db = await setup();
    const user = await addUser(db, 'Amy', { roles: { a: 'editor' } });
    await db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ('s', ?, '2999-01-01 00:00:00')").bind(user.id).run();
    const token = (await insertInvite(db, { role: 'editor', communityId: 'a', createdBy: user.id })).hash;

    await removeMember(db, 'a', user.id);

    expect(await userCount(db, user.id)).toBe(0);
    expect((await db.prepare('SELECT COUNT(*) AS total FROM logins').first()).total).toBe(0);
    expect((await db.prepare('SELECT COUNT(*) AS total FROM sessions').first()).total).toBe(0);
    expect(await inviteState(db, token)).toBe(null);
});

test('removeMember keeps a user who still has a role elsewhere, or is an owner', async () => {
    const db = await setup();
    const two = await addUser(db, 'Two', { roles: { a: 'editor', b: 'editor' } });
    const boss = await addUser(db, 'Boss', { owner: true, roles: { a: 'admin' } });
    await removeMember(db, 'a', two.id);
    await removeMember(db, 'a', boss.id);
    expect(await userCount(db, two.id)).toBe(1);
    expect(await userCount(db, boss.id)).toBe(1);
});

test('removeOwner keeps the community roles of that user', async () => {
    const db = await setup();
    const both = await addUser(db, 'Both', { owner: true, roles: { a: 'editor' } });
    await addUser(db, 'Other', { owner: true });
    expect(await removeOwner(db, both.id)).toBe(true);
    expect(await userCount(db, both.id)).toBe(1);
    expect(await getMemberRole(db, 'a', both.id)).toBe('editor');
});

test('removeOwner deletes a user who is then left with no owner flag and no role', async () => {
    const db = await setup();
    const first = await addUser(db, 'One', { owner: true });
    await addUser(db, 'Two', { owner: true });
    const token = (await insertInvite(db, { role: 'owner', communityId: null, createdBy: first.id })).hash;
    expect(await removeOwner(db, first.id)).toBe(true);
    expect(await userCount(db, first.id)).toBe(0);
    expect(await inviteState(db, token)).toBe(null);
});

test('a failed removeOwner (last owner) does not delete the user', async () => {
    const db = await setup();
    const only = await addUser(db, 'Only', { owner: true });
    expect(await removeOwner(db, only.id)).toBe(false);
    expect(await userCount(db, only.id)).toBe(1);
});
