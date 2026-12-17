import { expect, test } from 'vitest';
import { count, expectErrorRedirect, flashHtml, followRedirect, get, makePortalEnv, post, signIn } from '../../helpers/portal.js';
import { createCommunity } from '../../helpers/communities.js';
import { insertInvite, tokenFromPage } from '../../helpers/invites.js';
import { loadAccess } from '../../../src/portal/store/users.js';

test('only owners can use the owners pages', async () => {
    const env = makePortalEnv();
    await createCommunity(env.DB, 'a');
    const admin = await signIn(env, { roles: { a: 'admin' } });
    const owner = await signIn(env, { owner: true });
    const { hash } = await insertInvite(env.DB, { role: 'owner', communityId: null, createdBy: owner.user.id });

    expect((await get(env, '/owners', { cookie: admin.cookie })).response.status).toBe(403);
    const forms = { '/owners/invite': {}, '/owners/remove': { user_id: String(owner.user.id) }, '/owners/revoke': { invite: hash } };
    for (const [path, form] of Object.entries(forms)) {
        expect((await post(env, path, { cookie: admin.cookie, form })).response.status, path).toBe(403);
    }
    expect(await count(env, 'users', 'is_owner = 1')).toBe(1);
    expect(await count(env, 'invites')).toBe(1);
});

test('the owners page lists owners with names escaped, and tells the owner to revoke invites', async () => {
    const env = makePortalEnv();
    const owner = await signIn(env, { name: 'Boss <b>', owner: true });
    const { body } = await get(env, '/owners', { cookie: owner.cookie });
    expect(body).toContain('Boss &lt;b&gt;');
    expect(body).toContain('Remove<span class="visually-hidden"> Boss &lt;b&gt;</span>');
    expect(body).toContain('does not cancel an invite link');
});

test('inviting an owner shows the link once', async () => {
    const env = makePortalEnv();
    const owner = await signIn(env, { owner: true });
    const { body } = await post(env, '/owners/invite', { cookie: owner.cookie });
    const token = tokenFromPage(body);
    expect(token).not.toBe(null);
    expect(body).toContain('It works once and expires after 7 days.');
    const row = await env.DB.prepare('SELECT role, community_id FROM invites').first();
    expect({ ...row }).toEqual({ role: 'owner', community_id: null });
    expect(tokenFromPage((await get(env, '/owners', { cookie: owner.cookie })).body)).toBe(null);
});

test('an owner can revoke an owner invite, but not other invites through this page', async () => {
    const env = makePortalEnv();
    await createCommunity(env.DB, 'a');
    const owner = await signIn(env, { owner: true });
    const ownerInvite = await insertInvite(env.DB, { role: 'owner', communityId: null, createdBy: owner.user.id });
    const editorInvite = await insertInvite(env.DB, { role: 'editor', communityId: 'a', createdBy: owner.user.id });
    const refused = await post(env, '/owners/revoke', { cookie: owner.cookie, form: { invite: editorInvite.hash } });
    await expectErrorRedirect(env, owner.cookie, refused, '/owners', 'That invite does not exist.');
    expect(await count(env, 'invites')).toBe(2);
    expect((await post(env, '/owners/revoke', { cookie: owner.cookie, form: { invite: ownerInvite.hash } })).response.status).toBe(303);
    expect(await count(env, 'invites')).toBe(1);
});

test('an owner can remove another owner', async () => {
    const env = makePortalEnv();
    const first = await signIn(env, { owner: true });
    const second = await signIn(env, { owner: true });
    const { response } = await post(env, '/owners/remove', { cookie: first.cookie, form: { user_id: String(second.user.id) } });
    expect(response.status).toBe(303);
    expect((await loadAccess(env.DB, second.user.id)).isOwner).toBe(false);
});

test('the last owner cannot be removed, even by themselves', async () => {
    const env = makePortalEnv();
    const only = await signIn(env, { owner: true });
    const posted = await post(env, '/owners/remove', { cookie: only.cookie, form: { user_id: String(only.user.id) } });
    await expectErrorRedirect(env, only.cookie, posted, '/owners', 'That person is not a system owner, or is the last one. There must always be one system owner.');
    expect((await loadAccess(env.DB, only.user.id)).isOwner).toBe(true);
});

test('removing someone who is not an owner is an error', async () => {
    const env = makePortalEnv();
    const owner = await signIn(env, { owner: true });
    const other = await signIn(env, {});
    for (const user_id of [String(other.user.id), 'abc', '']) {
        const posted = await post(env, '/owners/remove', { cookie: owner.cookie, form: { user_id } });
        await expectErrorRedirect(env, owner.cookie, posted, '/owners', 'That person is not a system owner, or is the last one. There must always be one system owner.');
    }
    expect(await count(env, 'users', 'is_owner = 1')).toBe(1);
});

test('creating an owner invite confirms it on the page that shows the link', async () => {
    const env = makePortalEnv();
    const owner = await signIn(env, { owner: true });
    const { body } = await post(env, '/owners/invite', { cookie: owner.cookie });
    expect(body).toContain(flashHtml('success', 'Invite link created.'));
});

test('removing an owner and revoking an invite show a message on the owners page', async () => {
    const env = makePortalEnv();
    const owner = await signIn(env, { owner: true });
    const other = await signIn(env, { owner: true });
    const { hash } = await insertInvite(env.DB, { role: 'owner', communityId: null, createdBy: owner.user.id });
    const revoked = await followRedirect(env, owner.cookie, await post(env, '/owners/revoke', { cookie: owner.cookie, form: { invite: hash } }));
    expect(revoked.body).toContain(flashHtml('success', 'Invite revoked.'));
    const removed = await followRedirect(env, owner.cookie, await post(env, '/owners/remove', { cookie: owner.cookie, form: { user_id: String(other.user.id) } }));
    expect(removed.body).toContain(flashHtml('success', 'System owner removed.'));
    expect((await get(env, '/owners', { cookie: owner.cookie })).body).not.toContain('class="flash');
});
