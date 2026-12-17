import { describe, expect, test } from 'vitest';
import { count, expectErrorRedirect, flashHtml, followRedirect, get, makePortalEnv, post, signIn } from '../../helpers/portal.js';
import { createCommunity } from '../../helpers/communities.js';
import { insertInvite, tokenFromPage } from '../../helpers/invites.js';
import { getMemberRole } from '../../../src/portal/store/members.js';

async function setup() {
    const env = makePortalEnv();
    await createCommunity(env.DB, 'a');
    await createCommunity(env.DB, 'b');
    return env;
}

// The portal checks viewPeople before each route. Other checks are in the handlers.
const PEOPLE_POSTS = ['invite', 'remove', 'revoke'];

test.each([
    ['an owner', { owner: true }, 200],
    ['an admin', { roles: { a: 'admin' } }, 200],
    ['an editor', { roles: { a: 'editor' } }, 403],
    ['someone with a role in another community only', { roles: { b: 'admin' } }, 404],
])('%s opening the people page gets %i', async (label, options, status) => {
    const env = await setup();
    const person = await signIn(env, options);
    expect((await get(env, '/c/a/people', { cookie: person.cookie })).response.status).toBe(status);
});

describe.each([
    ['an editor', { roles: { a: 'editor' } }, 403],
    ['someone with a role in another community only', { roles: { b: 'admin' } }, 404],
])('%s', (label, options, status) => {
    test.each(PEOPLE_POSTS)(`posting to %s gets ${status} and changes nothing`, async (action) => {
        const env = await setup();
        const person = await signIn(env, options);
        const target = await signIn(env, { roles: { a: 'editor' } });
        const form = { user_id: String(target.user.id), role: 'editor', invite: 'x' };
        expect((await post(env, `/c/a/people/${action}`, { cookie: person.cookie, form })).response.status).toBe(status);
        expect(await getMemberRole(env.DB, 'a', target.user.id)).toBe('editor');
        expect(await count(env, 'invites')).toBe(0);
    });
});

test('the page is the People tab of the community page, with no heading or link of its own', async () => {
    const env = await setup();
    const admin = await signIn(env, { roles: { a: 'admin' } });
    const { body } = await get(env, '/c/a/people', { cookie: admin.cookie });
    expect(body).toContain('<h1>Name of a</h1>');
    expect(body).toContain('<h2 class="visually-hidden">People</h2>');
    expect(body).not.toContain('People in');
    expect(body).not.toContain('Back to');
});

test('the page lists members of this community only, with names escaped and the notes shown', async () => {
    const env = await setup();
    await signIn(env, { name: 'Edie <b>', roles: { a: 'editor' } });
    const admin = await signIn(env, { name: 'Ada', roles: { a: 'admin' } });
    await signIn(env, { name: 'Elsewhere', roles: { b: 'editor' } });
    const { body } = await get(env, '/c/a/people', { cookie: admin.cookie });
    expect(body).toContain('Ada');
    expect(body).toContain('Edie &lt;b&gt;');
    expect(body).not.toContain('Elsewhere');
    expect(body).toContain('System owners can also use every community.');
    expect(body).toContain('does not cancel an invite link');
});

test('an owner who also has a role here is tagged, with a note and a hidden warning on Remove', async () => {
    const env = await setup();
    const owner = await signIn(env, { name: 'Boss', owner: true, roles: { a: 'editor' } });
    await signIn(env, { name: 'Edie', roles: { a: 'editor' } });
    const { body } = await get(env, '/c/a/people', { cookie: owner.cookie });
    const row = (name) => body.split('<tr>').slice(1).find((part) => part.includes(`>${name}</span></button>`));
    expect(row('Boss')).toContain('<span class="tag">System owner</span>');
    expect(row('Boss')).toContain('This user is a system owner, so they can still edit every community without this role.');
    expect(row('Boss')).toContain('Remove<span class="visually-hidden"> Boss</span>');
    expect(row('Edie')).not.toContain('System owner');
});

test('the invite form offers the roles that the person may invite', async () => {
    const env = await setup();
    const owner = await signIn(env, { owner: true });
    const admin = await signIn(env, { roles: { a: 'admin' } });
    const ownerPage = (await get(env, '/c/a/people', { cookie: owner.cookie })).body;
    const adminPage = (await get(env, '/c/a/people', { cookie: admin.cookie })).body;
    expect(ownerPage).toContain('value="admin"');
    expect(ownerPage).toContain('value="editor"');
    expect(adminPage).toContain('value="editor"');
    expect(adminPage).not.toContain('value="admin"');
});

test('creating an invite shows the link once', async () => {
    const env = await setup();
    const admin = await signIn(env, { roles: { a: 'admin' } });
    const { response, body } = await post(env, '/c/a/people/invite', { cookie: admin.cookie, form: { role: 'editor' } });
    expect(response.status).toBe(200);
    const token = tokenFromPage(body);
    expect(token).not.toBe(null);
    expect(body).toContain(`https://admin.example.com/invite/${token}`);
    expect(body).toContain('It works once and expires after 7 days.');
    expect(tokenFromPage((await get(env, '/c/a/people', { cookie: admin.cookie })).body)).toBe(null);
});

test('an invite is made for this community, with the chosen role and the creator', async () => {
    const env = await setup();
    const admin = await signIn(env, { roles: { a: 'admin' } });
    await post(env, '/c/a/people/invite', { cookie: admin.cookie, form: { role: 'editor' } });
    const row = await env.DB.prepare('SELECT role, community_id, created_by FROM invites').first();
    expect({ ...row }).toEqual({ role: 'editor', community_id: 'a', created_by: admin.user.id });
});

test('an invite for a role the admin may not give is a 403', async () => {
    const env = await setup();
    const admin = await signIn(env, { roles: { a: 'admin' } });
    expect((await post(env, '/c/a/people/invite', { cookie: admin.cookie, form: { role: 'admin' } })).response.status).toBe(403);
    expect(await count(env, 'invites')).toBe(0);
});

test.each([
    ['an unknown role', { role: 'owner' }],
    ['no role', {}],
])('an invite with %s redirects to the people page with an error', async (label, form) => {
    const env = await setup();
    const admin = await signIn(env, { roles: { a: 'admin' } });
    const posted = await post(env, '/c/a/people/invite', { cookie: admin.cookie, form });
    await expectErrorRedirect(env, admin.cookie, posted, '/c/a/people', 'Choose a role: admin or editor.');
    expect(await count(env, 'invites')).toBe(0);
});

describe('revoking', () => {
    async function revokeSetup() {
        const env = await setup();
        const owner = await signIn(env, { owner: true });
        const admin = await signIn(env, { roles: { a: 'admin' } });
        const revoke = (hash) => post(env, '/c/a/people/revoke', { cookie: admin.cookie, form: { invite: hash } });
        return { env, owner, admin, revoke };
    }

    test('deletes an invite that the person may revoke', async () => {
        const { env, admin, revoke } = await revokeSetup();
        const invite = await insertInvite(env.DB, { role: 'editor', communityId: 'a', createdBy: admin.user.id });
        expect((await revoke(invite.hash)).response.status).toBe(303);
        expect(await count(env, 'invites')).toBe(0);
    });

    test('refuses an invite for a role the person may not revoke', async () => {
        const { env, owner, revoke } = await revokeSetup();
        const invite = await insertInvite(env.DB, { role: 'admin', communityId: 'a', createdBy: owner.user.id });
        expect((await revoke(invite.hash)).response.status).toBe(403);
        expect(await count(env, 'invites')).toBe(1);
    });

    test('does not find an invite of another community', async () => {
        const { env, owner, admin, revoke } = await revokeSetup();
        const invite = await insertInvite(env.DB, { role: 'editor', communityId: 'b', createdBy: owner.user.id });
        await expectErrorRedirect(env, admin.cookie, await revoke(invite.hash), '/c/a/people', 'That invite does not exist.');
        expect(await count(env, 'invites')).toBe(1);
    });

    test('does not find an unknown invite', async () => {
        const { env, admin, revoke } = await revokeSetup();
        await expectErrorRedirect(env, admin.cookie, await revoke('nope'), '/c/a/people', 'That invite does not exist.');
    });
});

test('Revoke buttons show only on invites the person may revoke', async () => {
    const env = await setup();
    const owner = await signIn(env, { owner: true });
    const admin = await signIn(env, { roles: { a: 'admin' } });
    await insertInvite(env.DB, { role: 'admin', communityId: 'a', createdBy: owner.user.id });
    await insertInvite(env.DB, { role: 'editor', communityId: 'a', createdBy: owner.user.id });
    const buttons = (body) => body.split('>Revoke<').length - 1;
    expect(buttons((await get(env, '/c/a/people', { cookie: admin.cookie })).body)).toBe(1);
    const ownerBody = (await get(env, '/c/a/people', { cookie: owner.cookie })).body;
    expect(buttons(ownerBody)).toBe(2);
    expect(ownerBody).toContain('Revoke<span class="visually-hidden"> Admin invite that expires ');
});

describe('removing', () => {
    test('takes the role away', async () => {
        const env = await setup();
        const admin = await signIn(env, { roles: { a: 'admin' } });
        const editor = await signIn(env, { roles: { a: 'editor' } });
        const { response } = await post(env, '/c/a/people/remove', { cookie: admin.cookie, form: { user_id: String(editor.user.id) } });
        expect(response.status).toBe(303);
        expect(await getMemberRole(env.DB, 'a', editor.user.id)).toBe(null);
    });

    test('is refused for a role the person may not remove', async () => {
        const env = await setup();
        const admin = await signIn(env, { roles: { a: 'admin' } });
        const otherAdmin = await signIn(env, { roles: { a: 'admin' } });
        const { response } = await post(env, '/c/a/people/remove', { cookie: admin.cookie, form: { user_id: String(otherAdmin.user.id) } });
        expect(response.status).toBe(403);
        expect(await getMemberRole(env.DB, 'a', otherAdmin.user.id)).toBe('admin');
    });

    test('redirects back with an error for someone with no role here', async () => {
        const env = await setup();
        const admin = await signIn(env, { roles: { a: 'admin' } });
        const victim = await signIn(env, { roles: { b: 'editor' } });
        const posted = await post(env, '/c/a/people/remove', { cookie: admin.cookie, form: { user_id: String(victim.user.id) } });
        await expectErrorRedirect(env, admin.cookie, posted, '/c/a/people', 'That person does not have a role here.');
        expect(await getMemberRole(env.DB, 'b', victim.user.id)).toBe('editor');
    });

    test.each([[''], ['abc'], ['-1'], ['99999999999999999999']])('redirects back with an error for the bad user ID %j', async (user_id) => {
        const env = await setup();
        const admin = await signIn(env, { roles: { a: 'admin' } });
        const posted = await post(env, '/c/a/people/remove', { cookie: admin.cookie, form: { user_id } });
        await expectErrorRedirect(env, admin.cookie, posted, '/c/a/people', 'That person does not have a role here.');
    });
});

test('creating an invite confirms it on the page that shows the link, and only once', async () => {
    const env = await setup();
    const { cookie } = await signIn(env, { roles: { a: 'admin' } });
    const { response, body } = await post(env, '/c/a/people/invite', { cookie, form: { role: 'editor' } });
    expect(response.status).toBe(200);
    expect(body).toContain(flashHtml('success', 'Invite link created.'));
    expect((await get(env, '/c/a/people', { cookie })).body).not.toContain('class="flash');
});

test('removing a person and revoking an invite show a message on the people page', async () => {
    const env = await setup();
    const admin = await signIn(env, { roles: { a: 'admin' } });
    const editor = await signIn(env, { roles: { a: 'editor' } });
    const { hash } = await insertInvite(env.DB, { role: 'editor', communityId: 'a', createdBy: admin.user.id });

    const removed = await followRedirect(env, admin.cookie, await post(env, '/c/a/people/remove', { cookie: admin.cookie, form: { user_id: String(editor.user.id) } }));
    expect(removed.body).toContain(flashHtml('success', 'Person removed.'));
    const revoked = await followRedirect(env, admin.cookie, await post(env, '/c/a/people/revoke', { cookie: admin.cookie, form: { invite: hash } }));
    expect(revoked.body).toContain(flashHtml('success', 'Invite revoked.'));
});
