import { describe, expect, test } from 'vitest';
import { sha256Hex } from '../../../src/crypto.js';
import { network } from '../../network.js';
import { count, expectErrorRedirect, flashHtml, followRedirect, get, makePortalEnv, post, signIn } from '../../helpers/portal.js';
import { clipAccountRow, connectLinkRows, expireConnectLinks } from '../../helpers/clip.js';
import { createCommunity, enableFeature } from '../../helpers/communities.js';
import { REVOKE_URL, twitchRevokeHandler } from '../../helpers/provider-api.js';
import { createClipConnectLink, getClipSettings, recordClip, saveClipAccount, setClipForbidden, setClipTokenBroken } from '../../../src/features/clip/store.js';

const PATH = '/clip-account';
// A request that comes from a link on the portal itself.
const FROM_PORTAL = { 'Sec-Fetch-Site': 'same-origin' };
const SETUP_MESSAGE = 'Finish the setup first, including TOKEN_ENCRYPTION_KEY (setup step g).';

async function setup({ connect = false, env: overrides } = {}) {
    const env = makePortalEnv(overrides);
    await createCommunity(env.DB, 'main');
    await createCommunity(env.DB, 'other');
    if (connect) {
        await saveClipAccount(env, {
            twitchUserId: '99',
            displayName: 'Clipper',
            accessToken: 'the-access-token',
            refreshToken: 'the-refresh-token',
            expiresAt: Date.now() + 3600 * 1000,
        });
    }
    const admin = await signIn(env, { name: 'Ada', roles: { main: 'admin' } });
    const editor = await signIn(env, { name: 'Edie', roles: { main: 'editor' } });
    const owner = await signIn(env, { name: 'Olly', owner: true });
    return { env, admin, editor, owner };
}

describe('access', () => {
    test('a system owner can open the page, even when no community has Clips on', async () => {
        const { env, owner } = await setup();
        const { response, body } = await get(env, PATH, { cookie: owner.cookie });
        expect(response.status).toBe(200);
        expect(body).toContain('<h1>Clips account</h1>');
    });

    test('admins and editors get 403 on every route, and nothing changes', async () => {
        const { env, admin, editor } = await setup({ connect: true });
        await enableFeature(env.DB, 'main', 'clip');
        for (const who of [admin, editor]) {
            expect((await get(env, PATH, { cookie: who.cookie })).response.status).toBe(403);
            expect((await get(env, `${PATH}/connect`, { cookie: who.cookie, headers: FROM_PORTAL })).response.status).toBe(403);
            expect((await post(env, `${PATH}/remove`, { cookie: who.cookie })).response.status).toBe(403);
        }
        expect((await clipAccountRow(env.DB)).twitch_user_id).toBe('99');
    });

    test('a signed-out visitor is sent home on every route', async () => {
        const { env } = await setup();
        for (const path of [PATH, `${PATH}/connect`]) {
            const { response } = await get(env, path, { headers: FROM_PORTAL });
            expect(response.status, path).toBe(303);
            expect(response.headers.get('Location'), path).toBe('/');
        }
        const posted = await post(env, `${PATH}/remove`);
        expect(posted.response.status).toBe(303);
        expect(posted.response.headers.get('Location')).toBe('/');
    });

    test('a remove request that does not come from the portal origin is refused', async () => {
        const { env, owner } = await setup({ connect: true });
        const { response } = await post(env, `${PATH}/remove`, { cookie: owner.cookie, origin: 'https://evil.test' });
        expect(response.status).toBe(403);
        expect(await clipAccountRow(env.DB)).not.toBeNull();
    });
});

describe('the page', () => {
    test('with no account, shows how to connect one, and a recommendation to use a bot account', async () => {
        const { env, owner } = await setup();
        const { body } = await get(env, PATH, { cookie: owner.cookie });
        expect(body).toContain('No Twitch account is connected for clips.');
        expect(body).toContain('<a class="button" href="/clip-account/connect" hx-boost="false">Connect with Twitch</a>');
        expect(body).toContain('We recommend a dedicated bot account, not anyone&#39;s personal account.');
        expect(body).toContain('To use another account, sign out of twitch.tv first.');
        expect(body).not.toContain('Remove account');
        expect(body).not.toContain('class="banner"');
        expect(body).not.toContain('add as my login');
    });

    test('with an account, shows its name and Remove, and says Remove deletes the saved clips of every community', async () => {
        const { env, owner } = await setup({ connect: true });
        const { body } = await get(env, PATH, { cookie: owner.cookie });
        expect(body).toContain('Clips are made by the Twitch account <strong>Clipper</strong>.');
        expect(body).toContain('action="/clip-account/remove"');
        expect(body).toContain('>Remove account</button>');
        expect(body).toContain('Removing the account also deletes the saved clips of every community.');
        expect(body).not.toContain('Connect with Twitch');
        expect(body).not.toContain('class="banner"');
    });

    test('a broken account shows a banner that tells the owner to remove it and connect again, and no Connect button', async () => {
        const { env, owner } = await setup({ connect: true });
        await setClipTokenBroken(env.DB, (await clipAccountRow(env.DB)).token_ciphertext);
        const { body } = await get(env, PATH, { cookie: owner.cookie });
        expect(body).toContain('The Twitch account for clips must be connected again. Until then, !clip does not work in any community. Remove the account, then connect it again.');
        expect(body).toContain('>Remove account</button>');
        expect(body).not.toContain('Connect with Twitch');
    });

    test.each([
        ['the encryption key', { TOKEN_ENCRYPTION_KEY: undefined }],
        ['the Twitch app', { TWITCH_CLIENT_SECRET: undefined }],
    ])('without %s, shows the setup message and no Connect button', async (name, overrides) => {
        const { env, owner } = await setup({ env: overrides });
        const { body } = await get(env, PATH, { cookie: owner.cookie });
        expect(body).toContain(SETUP_MESSAGE);
        expect(body).not.toContain('Connect with Twitch');
    });

    test('without the encryption key, shows the key maker', async () => {
        const { env, owner } = await setup({ env: { TOKEN_ENCRYPTION_KEY: undefined } });
        const { body } = await get(env, PATH, { cookie: owner.cookie });
        expect(body).toMatch(/<button[^>]*data-make-key[^>]*hidden/);
        expect(body).toMatch(/<div[^>]*data-key-result[^>]*hidden/);
        expect(body).toContain('openssl rand -base64 32');
    });

    test('with the encryption key set, shows no key maker, even when the Twitch app is missing', async () => {
        const { env, owner } = await setup({ env: { TWITCH_CLIENT_SECRET: undefined } });
        const { body } = await get(env, PATH, { cookie: owner.cookie });
        expect(body).toContain(SETUP_MESSAGE);
        expect(body).not.toContain('data-make-key');
        expect(body).not.toContain('openssl rand');
    });

    test('with no key and an account still stored, shows Remove, the setup message, and the key maker', async () => {
        const { env, owner } = await setup({ connect: true });
        const { body } = await get({ ...env, TOKEN_ENCRYPTION_KEY: undefined }, PATH, { cookie: owner.cookie });
        expect(body).toContain('>Remove account</button>');
        expect(body).toContain(SETUP_MESSAGE);
        expect(body).toContain('data-make-key');
    });
});

// Makes a connect link as the owner. Returns the token from the page.
async function makeLink(env, owner) {
    const { body } = await post(env, `${PATH}/connect-link`, { cookie: owner.cookie });
    return /https:\/\/admin\.example\.com\/clip-connect\/([A-Za-z0-9_-]{43})/.exec(body)?.[1];
}

const EXPIRED_MESSAGE = 'This connect link has expired or was used. Make a new one on the Clips account page.';

describe('connect', () => {
    test('starts the Twitch flow when no account is connected', async () => {
        const { env, owner } = await setup();
        const { response } = await get(env, `${PATH}/connect`, { cookie: owner.cookie, headers: FROM_PORTAL });
        expect(response.status).toBe(302);
        const location = new URL(response.headers.get('Location'));
        expect(location.origin + location.pathname).toBe('https://id.twitch.tv/oauth2/authorize');
        expect(location.searchParams.get('scope')).toBe('clips:edit');
        expect(location.searchParams.get('force_verify')).toBe('true');
    });

    test('without setup, redirects back with an error', async () => {
        const { env, owner } = await setup({ env: { TOKEN_ENCRYPTION_KEY: undefined } });
        const got = await get(env, `${PATH}/connect`, { cookie: owner.cookie, headers: FROM_PORTAL });
        await expectErrorRedirect(env, owner.cookie, got, PATH, SETUP_MESSAGE);
    });

    test.each([['a connected account'], ['a broken account']])('is refused for %s, and nothing starts', async (name) => {
        const { env, owner } = await setup({ connect: true });
        if (name === 'a broken account') {
            await setClipTokenBroken(env.DB, (await clipAccountRow(env.DB)).token_ciphertext);
        }
        const got = await get(env, `${PATH}/connect`, { cookie: owner.cookie, headers: FROM_PORTAL });
        expect(got.response.headers.getSetCookie().some((line) => line.startsWith('__Host-oauth='))).toBe(false);
        await expectErrorRedirect(env, owner.cookie, got, PATH, 'A Twitch account is already connected. Remove it first.');
        expect((await clipAccountRow(env.DB)).twitch_display_name).toBe('Clipper');
    });

    test('the removed routes of the community page are gone', async () => {
        const { env, owner } = await setup();
        await enableFeature(env.DB, 'main', 'clip');
        expect((await get(env, '/c/main/clip/connect', { cookie: owner.cookie, headers: FROM_PORTAL })).response.status).toBe(404);
        expect((await get(env, '/c/main/clip/connect-and-login', { cookie: owner.cookie, headers: FROM_PORTAL })).response.status).toBe(404);
    });

    describe('where the request comes from', () => {
        test.each([
            ['another site', { 'Sec-Fetch-Site': 'cross-site' }],
            ['a sibling site', { 'Sec-Fetch-Site': 'same-site' }],
            ['an address typed in the browser', { 'Sec-Fetch-Site': 'none' }],
            ['a different Referer without Sec-Fetch-Site', { Referer: 'https://evil.test/page' }],
            ['the portal Origin without Sec-Fetch-Site or Referer', { Origin: 'https://admin.example.com' }],
            ['no headers at all', {}],
            ['a cross-site request that also claims a portal Referer', { 'Sec-Fetch-Site': 'cross-site', Referer: 'https://admin.example.com/clip-account' }],
            ['a portal Referer without Sec-Fetch-Site', { Referer: 'https://admin.example.com/clip-account' }],
        ])('is refused for %s', async (name, headers) => {
            const { env, owner } = await setup();
            const got = await get(env, `${PATH}/connect`, { cookie: owner.cookie, headers });
            expect(got.response.headers.getSetCookie().some((line) => line.startsWith('__Host-oauth='))).toBe(false);
            await expectErrorRedirect(env, owner.cookie, got, PATH, 'Use the buttons on this page to connect a Twitch account.');
        });

        test('is accepted for Sec-Fetch-Site same-origin', async () => {
            const { env, owner } = await setup();
            const { response } = await get(env, `${PATH}/connect`, { cookie: owner.cookie, headers: FROM_PORTAL });
            expect(new URL(response.headers.get('Location')).host).toBe('id.twitch.tv');
        });
    });
});

describe('make a connect link', () => {
    test('the page shows the button and what it is for while no account is connected', async () => {
        const { env, owner } = await setup();
        const { body } = await get(env, PATH, { cookie: owner.cookie });
        expect(body).toContain('action="/clip-account/connect-link"');
        expect(body).toContain('>Make a connect link</button>');
        expect(body).toContain('without signing out of twitch.tv here');
    });

    test('the page shows no button while an account is connected', async () => {
        const { env, owner } = await setup({ connect: true });
        const { body } = await get(env, PATH, { cookie: owner.cookie });
        expect(body).not.toContain('Make a connect link');
    });

    test('shows the link once, with the notice and the flash, and stores only the hash', async () => {
        const { env, owner } = await setup();
        const { response, body } = await post(env, `${PATH}/connect-link`, { cookie: owner.cookie });
        expect(response.status).toBe(200);
        const token = /<pre>https:\/\/admin\.example\.com\/clip-connect\/([A-Za-z0-9_-]{43})<\/pre>/.exec(body)?.[1];
        expect(token).toBeDefined();
        expect(body).toContain(flashHtml('success', 'Connect link made.'));
        expect(body).toContain('Copy this link now. It cannot be shown again.');
        expect(body).toContain('It works once and expires after 5 minutes.');
        expect(body).toContain('Do not paste it into a chat app, because a link preview can use it up.');
        expect(JSON.stringify(await connectLinkRows(env.DB))).not.toContain(token);
        expect(await count(env, 'clip_connect_links')).toBe(1);
        const again = await get(env, PATH, { cookie: owner.cookie });
        expect(again.body).not.toContain(token);
    });

    test('admins and editors get 403, and no link is made', async () => {
        const { env, admin, editor } = await setup();
        for (const who of [admin, editor]) {
            expect((await post(env, `${PATH}/connect-link`, { cookie: who.cookie })).response.status).toBe(403);
        }
        expect(await count(env, 'clip_connect_links')).toBe(0);
    });

    test('a signed-out visitor is sent home, and no link is made', async () => {
        const { env } = await setup();
        const { response } = await post(env, `${PATH}/connect-link`);
        expect(response.status).toBe(303);
        expect(response.headers.get('Location')).toBe('/');
        expect(await count(env, 'clip_connect_links')).toBe(0);
    });

    test('a request that does not come from the portal origin is refused', async () => {
        const { env, owner } = await setup();
        const { response } = await post(env, `${PATH}/connect-link`, { cookie: owner.cookie, origin: 'https://evil.test' });
        expect(response.status).toBe(403);
        expect(await count(env, 'clip_connect_links')).toBe(0);
    });

    test('without setup, redirects back with the setup message, and makes no link', async () => {
        const { env, owner } = await setup({ env: { TOKEN_ENCRYPTION_KEY: undefined } });
        const posted = await post(env, `${PATH}/connect-link`, { cookie: owner.cookie });
        await expectErrorRedirect(env, owner.cookie, posted, PATH, SETUP_MESSAGE);
        expect(await count(env, 'clip_connect_links')).toBe(0);
    });

    test('with an account connected, redirects back with an error, and makes no link', async () => {
        const { env, owner } = await setup({ connect: true });
        const posted = await post(env, `${PATH}/connect-link`, { cookie: owner.cookie });
        await expectErrorRedirect(env, owner.cookie, posted, PATH, 'A Twitch account is already connected. Remove it first.');
        expect(await count(env, 'clip_connect_links')).toBe(0);
    });
});

describe('open a connect link', () => {
    function isOauthCookie(line) {
        return line.startsWith('__Host-oauth=') && !line.includes('Max-Age=0');
    }

    test('sends the browser to Twitch for clips:edit, with no session, and the link cannot be used again', async () => {
        const { env, owner } = await setup();
        const token = await makeLink(env, owner);
        const { response } = await get(env, `/clip-connect/${token}`, { headers: { 'Sec-Fetch-Site': 'none' } });
        expect(response.status).toBe(302);
        const location = new URL(response.headers.get('Location'));
        expect(location.origin + location.pathname).toBe('https://id.twitch.tv/oauth2/authorize');
        expect(location.searchParams.get('scope')).toBe('clips:edit');
        expect(location.searchParams.get('force_verify')).toBe('true');
        const cookie = response.headers.getSetCookie().find(isOauthCookie);
        const saved = JSON.parse(decodeURIComponent(cookie.split(';')[0].split('=')[1]));
        expect(saved.clip).toEqual({ fromLink: true });
        expect(saved.state).toBe(location.searchParams.get('state'));
        const [row] = await connectLinkRows(env.DB);
        expect(row.state_hash).toBe(await sha256Hex(saved.state));
        expect(row.user_id).toBe(owner.user.id);
        expect(await count(env, 'clip_connect_links')).toBe(1);

        const second = await get(env, `/clip-connect/${token}`);
        expect(second.response.status).toBe(400);
        expect(second.body).toContain(flashHtml('error', EXPIRED_MESSAGE));
    });

    test('works without any headers', async () => {
        const { env, owner } = await setup();
        const token = await makeLink(env, owner);
        const { response } = await get(env, `/clip-connect/${token}`);
        expect(new URL(response.headers.get('Location')).host).toBe('id.twitch.tv');
    });

    test('with an unknown token, shows the error page and does not redirect', async () => {
        const { env, owner } = await setup();
        await makeLink(env, owner);
        const { response, body } = await get(env, `/clip-connect/${'x'.repeat(43)}`);
        expect(response.status).toBe(400);
        expect(response.headers.get('Location')).toBeNull();
        expect(response.headers.getSetCookie().some(isOauthCookie)).toBe(false);
        expect(body).toContain(flashHtml('error', EXPIRED_MESSAGE));
        expect(await count(env, 'clip_connect_links')).toBe(1);
    });

    test('with a token that has the wrong shape, shows the not found page', async () => {
        const { env } = await setup();
        expect((await get(env, '/clip-connect/abc')).response.status).toBe(404);
    });

    test('with an expired link, shows the error page and does not redirect', async () => {
        const { env, owner } = await setup();
        const token = await makeLink(env, owner);
        await expireConnectLinks(env.DB);
        const { response, body } = await get(env, `/clip-connect/${token}`);
        expect(response.status).toBe(400);
        expect(response.headers.get('Location')).toBeNull();
        expect(response.headers.getSetCookie().some(isOauthCookie)).toBe(false);
        expect(body).toContain(flashHtml('error', EXPIRED_MESSAGE));
        expect(body).not.toContain(token);
    });

    test('with an account connected, shows the error page and does not redirect', async () => {
        const { env, owner } = await setup({ connect: true });
        // Connecting an account removes every link, so add one after, to test this check on its own.
        const token = await createClipConnectLink(env.DB, owner.user.id);
        const { response, body } = await get(env, `/clip-connect/${token}`);
        expect(response.status).toBe(400);
        expect(response.headers.getSetCookie().some(isOauthCookie)).toBe(false);
        expect(body).toContain(flashHtml('error', 'A Twitch account is already connected. Remove it first.'));
    });

    test('a link made before an account was connected stops working once an account is connected', async () => {
        const { env, owner } = await setup();
        const token = await makeLink(env, owner);
        await saveClipAccount(env, { twitchUserId: '99', displayName: 'Clipper', accessToken: 'a', refreshToken: 'b', expiresAt: Date.now() + 3600 * 1000 });
        const { response, body } = await get(env, `/clip-connect/${token}`);
        expect(response.status).toBe(400);
        expect(body).toContain(flashHtml('error', EXPIRED_MESSAGE));
    });

    test('without setup, shows the setup message and does not redirect', async () => {
        const { env, owner } = await setup();
        const token = await makeLink(env, owner);
        const { response, body } = await get({ ...env, TOKEN_ENCRYPTION_KEY: undefined }, `/clip-connect/${token}`);
        expect(response.status).toBe(400);
        expect(body).toContain(flashHtml('error', SETUP_MESSAGE));
    });

    test('when the owner who made the link lost the owner role, shows the error page and does not redirect', async () => {
        const { env, owner } = await setup();
        const token = await makeLink(env, owner);
        await env.DB.prepare('UPDATE users SET is_owner = 0 WHERE id = ?').bind(owner.user.id).run();
        const { response, body } = await get(env, `/clip-connect/${token}`);
        expect(response.status).toBe(400);
        expect(response.headers.getSetCookie().some(isOauthCookie)).toBe(false);
        expect(body).toContain(flashHtml('error', 'The person who made this link no longer has access to connect the account.'));
    });
});

describe('remove', () => {
    test('revokes the tokens, forgets the account, and shows a message that says the saved clips of every community are deleted', async () => {
        const { env, owner } = await setup({ connect: true });
        const calls = [];
        network.use(twitchRevokeHandler({}, calls));
        const posted = await post(env, `${PATH}/remove`, { cookie: owner.cookie });
        const followed = await followRedirect(env, owner.cookie, posted);
        expect(followed.location).toBe(PATH);
        expect(followed.body).toContain(flashHtml('success', 'Account removed, and the saved clips of every community deleted. To be sure it has no access, also disconnect the app in Twitch Connections settings.'));
        expect(followed.body).toContain('No Twitch account is connected for clips.');
        expect(calls.map((call) => new URLSearchParams(call.body).get('token'))).toEqual(['the-access-token', 'the-refresh-token']);
        expect(calls[0].url).toBe(REVOKE_URL);
        expect(await clipAccountRow(env.DB)).toBeNull();
    });

    test('deletes the saved clips of every community, and clears every forbidden mark', async () => {
        const { env, owner } = await setup({ connect: true });
        for (const id of ['main', 'other']) {
            await recordClip(env.DB, id, { clipId: `clip-${id}`, editUrl: null, title: null, requestedBy: null, twitchUserId: '99' });
            await setClipForbidden(env.DB, id, '99');
        }
        network.use(twitchRevokeHandler());
        await post(env, `${PATH}/remove`, { cookie: owner.cookie });
        expect(await count(env, 'clips')).toBe(0);
        expect((await getClipSettings(env.DB, 'main')).forbidden).toBe(false);
        expect((await getClipSettings(env.DB, 'other')).forbidden).toBe(false);
    });

    test('works for a broken account, and the Connect button shows again afterwards', async () => {
        const { env, owner } = await setup({ connect: true });
        await setClipTokenBroken(env.DB, (await clipAccountRow(env.DB)).token_ciphertext);
        network.use(twitchRevokeHandler());
        await post(env, `${PATH}/remove`, { cookie: owner.cookie });
        const { body } = await get(env, PATH, { cookie: owner.cookie });
        expect(body).toContain('>Connect with Twitch</a>');
        expect(body).not.toContain('Remove account');
        expect(body).not.toContain('class="banner"');
    });

    test('with no account, shows the same message and makes no request to Twitch', async () => {
        const { env, owner } = await setup();
        // No handler is set up, so a request to Twitch would fail the test (see test/setup.js).
        const posted = await post(env, `${PATH}/remove`, { cookie: owner.cookie });
        expect(posted.response.status).toBe(303);
        expect(posted.response.headers.get('Location')).toBe(PATH);
        const followed = await followRedirect(env, owner.cookie, posted);
        expect(followed.body).toContain(flashHtml('success', 'Account removed, and the saved clips of every community deleted. To be sure it has no access, also disconnect the app in Twitch Connections settings.'));
    });
});
