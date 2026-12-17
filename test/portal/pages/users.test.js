import { expect, test } from 'vitest';
import { count, expectErrorRedirect, flashHtml, followRedirect, get, makePortalEnv, post, signIn } from '../../helpers/portal.js';
import { createCommunity } from '../../helpers/communities.js';
import { addLoginRow } from '../../helpers/users.js';

// An ID that no user has, worked out from the data.
async function missingUserId(env) {
    const row = await env.DB.prepare('SELECT MAX(id) AS highest FROM users').first();
    return row.highest + 1000;
}

test('only owners can use the users routes', async () => {
    const env = makePortalEnv();
    await createCommunity(env.DB, 'a');
    const admin = await signIn(env, { roles: { a: 'admin' } });
    const owner = await signIn(env, { owner: true });
    expect((await get(env, '/users', { cookie: admin.cookie })).response.status).toBe(403);
    expect((await get(env, `/users/${owner.user.id}/delete`, { cookie: admin.cookie })).response.status).toBe(403);
    expect((await post(env, `/users/${owner.user.id}/delete`, { cookie: admin.cookie })).response.status).toBe(403);
    expect(await count(env, 'users')).toBe(2);
});

test('the users page shows every user with names, owner flag, and roles, and no delete link for yourself', async () => {
    const env = makePortalEnv();
    await createCommunity(env.DB, 'a');
    const owner = await signIn(env, { name: 'Boss', owner: true });
    await addLoginRow(env.DB, owner.user.id, 'discord', '777', 'Boss D');
    const amy = await signIn(env, { name: 'Amy <b>', roles: { a: 'admin' } });
    const { response, body } = await get(env, '/users', { cookie: owner.cookie });
    expect(response.status).toBe(200);
    expect(body).toContain('Amy &lt;b&gt;');
    expect(body).toContain('Boss D');
    expect(body).toContain('Name of a: Admin');
    expect(body).toContain('A user who is not a system owner and has no community role is deleted automatically.');
    expect(body).toContain(`/users/${amy.user.id}/delete`);
    expect(body).toContain('Delete<span class="visually-hidden"> Amy &lt;b&gt;</span>');
    expect(body).not.toContain(`/users/${owner.user.id}/delete`);
});

test('the delete page asks for confirmation and changes nothing', async () => {
    const env = makePortalEnv();
    const owner = await signIn(env, { owner: true });
    const other = await signIn(env, { name: 'Target' });
    const { response, body } = await get(env, `/users/${other.user.id}/delete`, { cookie: owner.cookie });
    expect(response.status).toBe(200);
    expect(body).toContain('Target');
    expect(body).toContain(`action="/users/${other.user.id}/delete"`);
    expect(body).toContain('does not cancel an invite link');
    expect(await count(env, 'users')).toBe(2);
});

test('posting the delete removes the user', async () => {
    const env = makePortalEnv();
    const owner = await signIn(env, { owner: true });
    const target = await signIn(env, {});
    const { response } = await post(env, `/users/${target.user.id}/delete`, { cookie: owner.cookie });
    expect(response.status).toBe(303);
    expect(response.headers.get('Location')).toBe('/users');
    expect(await count(env, 'users', 'id = ?', target.user.id)).toBe(0);
});

test('an owner cannot delete themselves', async () => {
    const env = makePortalEnv();
    const owner = await signIn(env, { owner: true });
    await signIn(env, { owner: true });
    for (const result of [
        await post(env, `/users/${owner.user.id}/delete`, { cookie: owner.cookie }),
        await get(env, `/users/${owner.user.id}/delete`, { cookie: owner.cookie }),
    ]) {
        await expectErrorRedirect(env, owner.cookie, result, '/users', 'You cannot delete yourself.');
    }
    expect(await count(env, 'users')).toBe(2);
});

test('an unknown or malformed user is an error', async () => {
    const env = makePortalEnv();
    const owner = await signIn(env, { owner: true });
    const missing = await missingUserId(env);
    for (const result of [
        await get(env, `/users/${missing}/delete`, { cookie: owner.cookie }),
        await post(env, `/users/${missing}/delete`, { cookie: owner.cookie }),
    ]) {
        await expectErrorRedirect(env, owner.cookie, result, '/users', 'That user does not exist.');
    }
    // A malformed ID does not match a route.
    expect((await get(env, '/users/abc/delete', { cookie: owner.cookie })).response.status).toBe(404);
    expect((await post(env, '/users/abc/delete', { cookie: owner.cookie })).response.status).toBe(404);
    expect(await count(env, 'users')).toBe(1);
});

test('deleting a user shows a message on the users page, once', async () => {
    const env = makePortalEnv();
    const owner = await signIn(env, { owner: true });
    const other = await signIn(env, { owner: true });
    const deleted = await followRedirect(env, owner.cookie, await post(env, `/users/${other.user.id}/delete`, { cookie: owner.cookie }));
    expect(deleted.location).toBe('/users');
    expect(deleted.body).toContain(flashHtml('success', 'User deleted.'));
    expect((await get(env, '/users', { cookie: owner.cookie })).body).not.toContain('class="flash');
});
