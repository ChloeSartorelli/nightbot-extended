import { describe, expect, test } from 'vitest';
import { count, flashHtml, followRedirect, get, makePortalEnv, post, signIn } from '../../helpers/portal.js';
import { createCommunity } from '../../helpers/communities.js';
import { insertInvite } from '../../helpers/invites.js';
import { getMemberRole } from '../../../src/portal/store/members.js';
import { loadAccess } from '../../../src/portal/store/users.js';

async function setup() {
    const env = makePortalEnv();
    await createCommunity(env.DB, 'a');
    const owner = await signIn(env, { name: 'Boss', owner: true });
    return { env, owner };
}

test('a signed-out visitor sees the invite, in words, and sign-in buttons that carry it', async () => {
    const { env, owner } = await setup();
    const { token } = await insertInvite(env.DB, { role: 'editor', communityId: 'a', createdBy: owner.user.id });
    const { response, body } = await get(env, `/invite/${token}`);
    expect(response.status).toBe(200);
    expect(body).toContain('You can join <strong>Name of a</strong> as <strong>an editor</strong>.');
    expect(body).toContain(`href="/login/twitch?invite=${token}"`);
    expect(body).toContain(`href="/login/discord?invite=${token}"`);
    expect(body).not.toContain('Accept');
});

test('the invite text uses the right article, and an owner invite is described as such', async () => {
    const { env, owner } = await setup();
    const admin = await insertInvite(env.DB, { role: 'admin', communityId: 'a', createdBy: owner.user.id });
    const ownerInvite = await insertInvite(env.DB, { role: 'owner', communityId: null, createdBy: owner.user.id });
    expect((await get(env, `/invite/${admin.token}`)).body).toContain('as <strong>an admin</strong>.');
    expect((await get(env, `/invite/${ownerInvite.token}`)).body).toContain('You can become a system owner of this service.');
});

test('a signed-in visitor sees an Accept button, and viewing does not use the invite', async () => {
    const { env, owner } = await setup();
    const { token } = await insertInvite(env.DB, { role: 'admin', communityId: 'a', createdBy: owner.user.id });
    const guest = await signIn(env, {});
    const { body } = await get(env, `/invite/${token}`, { cookie: guest.cookie });
    expect(body).toContain(`action="/invite/${token}"`);
    expect(body).toContain('Accept');
    expect(await count(env, 'invites', 'used_at IS NULL')).toBe(1);
    expect(await getMemberRole(env.DB, 'a', guest.user.id)).toBe(null);
});

test('accepting grants the role and goes home', async () => {
    const { env, owner } = await setup();
    const { token } = await insertInvite(env.DB, { role: 'editor', communityId: 'a', createdBy: owner.user.id });
    const guest = await signIn(env, {});
    const { response } = await post(env, `/invite/${token}`, { cookie: guest.cookie });
    expect(response.status).toBe(303);
    expect(response.headers.get('Location')).toBe('/');
    expect(await getMemberRole(env.DB, 'a', guest.user.id)).toBe('editor');
});

test('accepting an owner invite makes the user an owner', async () => {
    const { env, owner } = await setup();
    const { token } = await insertInvite(env.DB, { role: 'owner', communityId: null, createdBy: owner.user.id });
    const guest = await signIn(env, {});
    await post(env, `/invite/${token}`, { cookie: guest.cookie });
    expect((await loadAccess(env.DB, guest.user.id)).isOwner).toBe(true);
});

// Makes an invite that is in the given state. Returns its token.
async function inviteInState(env, owner, state) {
    if (state === 'unknown') {
        return 'z'.repeat(43);
    }
    const invite = await insertInvite(env.DB, { role: 'editor', communityId: 'a', createdBy: owner.user.id });
    if (state === 'used') {
        await post(env, `/invite/${invite.token}`, { cookie: (await signIn(env, {})).cookie });
    }
    if (state === 'expired') {
        await env.DB.prepare("UPDATE invites SET expires_at = datetime('now', '-1 second') WHERE token_hash = ?").bind(invite.hash).run();
    }
    if (state === 'revoked') {
        await post(env, '/c/a/people/revoke', { cookie: owner.cookie, form: { invite: invite.hash } });
    }
    return invite.token;
}

describe.each([
    ['used', 410, 'already used'],
    ['expired', 410, 'expired'],
    ['revoked', 404, 'The link is not correct, or the invite was revoked.'],
    ['unknown', 404, 'The link is not correct, or the invite was revoked.'],
])('a %s invite', (state, status, text) => {
    test('shows a page that says why', async () => {
        const { env, owner } = await setup();
        const token = await inviteInState(env, owner, state);
        const { response, body } = await get(env, `/invite/${token}`);
        expect(response.status).toBe(status);
        expect(body).toContain(text);
    });

    test('is refused when accepted, and gives no role', async () => {
        const { env, owner } = await setup();
        const token = await inviteInState(env, owner, state);
        const guest = await signIn(env, {});
        const { response, body } = await post(env, `/invite/${token}`, { cookie: guest.cookie });
        expect(response.status).toBe(status);
        expect(body).toContain(text);
        expect(await getMemberRole(env.DB, 'a', guest.user.id)).toBe(null);
    });
});

test('accepting needs a signed-in user and does not use the invite otherwise', async () => {
    const { env, owner } = await setup();
    const { token } = await insertInvite(env.DB, { role: 'editor', communityId: 'a', createdBy: owner.user.id });
    const { response } = await post(env, `/invite/${token}`);
    expect(response.status).toBe(303);
    expect(response.headers.get('Location')).toBe('/');
    expect(await count(env, 'invites', 'used_at IS NULL')).toBe(1);
});

test('the community name in an invite is escaped', async () => {
    const env = makePortalEnv();
    await env.DB.prepare("INSERT INTO communities (id, name, secret_hash) VALUES ('x', '<script>x</script>', 'h')").run();
    const owner = await signIn(env, { owner: true });
    const { token } = await insertInvite(env.DB, { role: 'editor', communityId: 'x', createdBy: owner.user.id });
    const { body } = await get(env, `/invite/${token}`);
    expect(body).not.toContain('<script>x');
});

test('accepting an invite shows a message on the next page', async () => {
    const { env, owner } = await setup();
    const { token } = await insertInvite(env.DB, { role: 'editor', communityId: 'a', createdBy: owner.user.id });
    const person = await signIn(env, {});
    const afterRedirect = await followRedirect(env, person.cookie, await post(env, `/invite/${token}`, { cookie: person.cookie }));
    expect(afterRedirect.cookie).toContain('__Host-flash=');
    expect(afterRedirect.response.status).toBe(303);
    // That page is "/", which redirects again. Send the flash cookie again, because the test does not follow redirects.
    const again = await get(env, afterRedirect.location, { cookie: afterRedirect.cookie });
    expect(again.response.status).toBe(303);
    const final = await get(env, again.response.headers.get('Location'), { cookie: afterRedirect.cookie });
    expect(final.body).toContain(flashHtml('success', 'Invite accepted.'));
});

test('accepting an invite that was used is refused with a 410 and no flash message', async () => {
    const { env, owner } = await setup();
    const { token } = await insertInvite(env.DB, { role: 'editor', communityId: 'a', createdBy: owner.user.id });
    const person = await signIn(env, {});
    await post(env, `/invite/${token}`, { cookie: person.cookie });
    const { response, body } = await post(env, `/invite/${token}`, { cookie: person.cookie });
    expect(response.status).toBe(410);
    expect(body).not.toContain('class="flash');
});
