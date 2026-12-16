import { expect, test } from 'vitest';
import { count, expectErrorRedirect, flashHtml, followRedirect, get, makePortalEnv, post, signIn } from '../../helpers/portal.js';
import { addLoginRow } from '../../helpers/users.js';
import { createSession, getSessionUser } from '../../../src/portal/auth/sessions.js';
import { listLogins } from '../../../src/portal/store/users.js';

test('the account routes need a signed-in user', async () => {
    const env = makePortalEnv();
    expect((await get(env, '/account')).response.status).toBe(303);
    expect((await post(env, '/account/unlink', { form: {} })).response.status).toBe(303);
});

test('the account page lists logins, with names escaped, and add buttons for providers not linked', async () => {
    const env = makePortalEnv();
    const { user, cookie } = await signIn(env, { name: 'Night <b>', provider: 'twitch' });
    const { response, body } = await get(env, '/account', { cookie });
    expect(response.status).toBe(200);
    expect(body).toContain('Night &lt;b&gt;');
    expect(body).toContain(`twitch:${user.providerUserId}`);
    expect(body).toContain('href="/account/link/discord"');
    expect(body).not.toContain('href="/account/link/twitch"');
    // One login: nothing to unlink.
    expect(body).not.toContain('action="/account/unlink"');
});

test('with every provider linked there are no add buttons, and each login can be unlinked', async () => {
    const env = makePortalEnv();
    const { user, cookie } = await signIn(env, { provider: 'twitch' });
    await addLoginRow(env.DB, user.id, 'discord', '777', 'Night D');
    const { body } = await get(env, '/account', { cookie });
    expect(body).not.toContain('/account/link/');
    expect(body.split('action="/account/unlink"').length - 1).toBe(2);
    expect(body).toContain('Unlink<span class="visually-hidden"> Discord login Night D</span>');
});

test('unlinking removes one login and ends the other sessions of the user', async () => {
    const env = makePortalEnv();
    const { user, cookie } = await signIn(env, {});
    await addLoginRow(env.DB, user.id, 'discord', '777', 'D');
    const otherSession = await createSession(env.DB, user.id);

    const { response } = await post(env, '/account/unlink', { cookie, form: { provider: 'discord', provider_user_id: '777' } });

    expect(response.status).toBe(303);
    expect(response.headers.get('Location')).toBe('/account');
    expect((await listLogins(env.DB, user.id)).map((login) => login.provider)).toEqual(['twitch']);
    expect(await getSessionUser(env.DB, otherSession)).toBe(null);
    // The session that made the request stays.
    expect((await get(env, '/account', { cookie })).response.status).toBe(200);
});

test('a refused unlink keeps every login and every session', async () => {
    const env = makePortalEnv();
    const me = await signIn(env, {});
    const otherSession = await createSession(env.DB, me.user.id);
    const other = await signIn(env, {});
    await addLoginRow(env.DB, other.user.id, 'discord', '888', 'Other D');

    const onlyLogin = await post(env, '/account/unlink', { cookie: me.cookie, form: { provider: me.user.provider, provider_user_id: me.user.providerUserId } });
    const notMine = await post(env, '/account/unlink', { cookie: me.cookie, form: { provider: 'discord', provider_user_id: '888' } });
    const missing = await post(env, '/account/unlink', { cookie: me.cookie, form: {} });

    for (const result of [onlyLogin, notMine, missing]) {
        await expectErrorRedirect(env, me.cookie, result, '/account', 'That login cannot be unlinked. It is not yours, or it is your only login.');
    }
    expect(await count(env, 'logins')).toBe(3);
    expect(await getSessionUser(env.DB, otherSession)).not.toBe(null);
});

test('unlinking a login shows a message on the account page, once', async () => {
    const env = makePortalEnv();
    const { user, cookie } = await signIn(env, { provider: 'twitch' });
    await addLoginRow(env.DB, user.id, 'discord', '777', 'Disc');
    const unlinked = await followRedirect(env, cookie, await post(env, '/account/unlink', { cookie, form: { provider: 'discord', provider_user_id: '777' } }));
    expect(unlinked.location).toBe('/account');
    expect(unlinked.body).toContain(flashHtml('success', 'Login unlinked.'));
    expect((await get(env, '/account', { cookie })).body).not.toContain('class="flash');
});
