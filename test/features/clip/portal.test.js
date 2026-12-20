import { describe, expect, test, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { network } from '../../network.js';
import { count, expectFieldError, expectErrorRedirect, flashHtml, followRedirect, get, inputTag, makePortalEnv, post, signIn } from '../../helpers/portal.js';
import { createCommunity, enableFeature } from '../../helpers/communities.js';
import { addLoginRow } from '../../helpers/users.js';
import { CLIPS_URL, REVOKE_URL, twitchGetClipsHandler, twitchRevokeHandler } from '../../helpers/provider-api.js';
import { getClipSettings, recordClip, saveClipAccount, saveClipSettings, setClipProblem } from '../../../src/features/clip/store.js';

// A request that comes from a link on the portal itself.
const FROM_PORTAL = { 'Sec-Fetch-Site': 'same-origin' };

async function setProblem(env, problem) {
    const { token_ciphertext } = await env.DB.prepare('SELECT token_ciphertext FROM clip_settings').first();
    await setClipProblem(env.DB, 'main', problem, token_ciphertext);
}

const BASE = '/c/main/clip';
const LENGTH_FIELD = { inputId: 'clip-length', label: 'Clip length in seconds (5 to 60)' };

async function setup({ connect = true, channel = true, env: overrides } = {}) {
    const env = makePortalEnv(overrides);
    await createCommunity(env.DB, 'main');
    await createCommunity(env.DB, 'other');
    await enableFeature(env.DB, 'main', 'clip');
    if (channel) {
        await env.DB.prepare("UPDATE communities SET twitch_channel_id = '555', twitch_channel_name = 'Chan' WHERE id = 'main'").run();
    }
    if (connect) {
        await saveClipAccount(env, 'main', {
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

function quietErrors() {
    return vi.spyOn(console, 'error').mockImplementation(() => {});
}

const twitchClip = (overrides = {}) => ({
    id: 'ClipOne',
    url: 'https://clips.twitch.tv/ClipOne',
    thumbnail_url: 'https://static-cdn.jtvnw.net/twitch-clips-thumbnails-prod/ClipOne/preview.jpg',
    title: 'Twitch title',
    video_id: '1234567',
    vod_offset: 3725,
    creator_name: 'Clipper',
    created_at: '2026-12-18T01:00:00Z',
    duration: 30,
    ...overrides,
});

function mockClips(clips, calls = []) {
    network.use(twitchGetClipsHandler({ json: { data: clips } }, calls));
    return calls;
}

// Saves a clip for the account that is connected now.
async function addClip(env, clipId, extra = {}) {
    const { token_ciphertext } = await env.DB.prepare("SELECT token_ciphertext FROM clip_settings WHERE community_id = 'main'").first();
    await recordClip(env.DB, 'main', {
        ciphertext: token_ciphertext,
        clipId,
        editUrl: `https://clips.twitch.tv/${clipId}/edit`,
        title: 'Stored title',
        requestedBy: 'Viewer',
        ...extra,
    });
}

describe('access', () => {
    test('admin, editor, and owner can open the page', async () => {
        const { env, admin, editor, owner } = await setup();
        for (const who of [admin, editor, owner]) {
            const { response, body } = await get(env, BASE, { cookie: who.cookie });
            expect(response.status).toBe(200);
            expect(body).toContain('<h1>Clips</h1>');
        }
    });

    test('a user outside the community gets 404, and a signed-out visitor is sent home', async () => {
        const { env } = await setup();
        const other = await signIn(env, { roles: { other: 'admin' } });
        expect((await get(env, BASE, { cookie: other.cookie })).response.status).toBe(404);
        const out = await get(env, BASE);
        expect(out.response.status).toBe(303);
        expect(out.response.headers.get('Location')).toBe('/');
    });

    test('editors get 403 on every action', async () => {
        const { env, editor } = await setup();
        for (const path of ['/connect', '/connect-and-login']) {
            expect((await get(env, `${BASE}${path}`, { cookie: editor.cookie, headers: FROM_PORTAL })).response.status, path).toBe(403);
        }
        for (const path of ['/settings', '/remove']) {
            expect((await post(env, `${BASE}${path}`, { cookie: editor.cookie, form: { duration: '20' } })).response.status, path).toBe(403);
        }
        expect((await getClipSettings(env.DB, 'main')).account).not.toBe(null);
        expect((await getClipSettings(env.DB, 'main')).duration).toBe(30);
    });
});

describe('the page', () => {
    test('shows the breadcrumbs, help links, channel, account, and length', async () => {
        const { env, editor } = await setup();
        const { body } = await get(env, BASE, { cookie: editor.cookie });
        expect(body).toContain('aria-label="Breadcrumb"');
        expect(body).toContain('href="/c/main/features/clip/setup"');
        expect(body).toContain('Clips are made from the Twitch channel <strong>Chan</strong>.');
        expect(body).toContain('Clips are made by the Twitch account <strong>Clipper</strong>.');
        expect(body).toContain('Clips are 30 seconds long.');
        expect(body).toContain('Viewers can set the clip title.');
        expect(body).not.toContain('Connect with Twitch');
        expect(body).not.toContain('name="duration"');
    });

    test('with no channel, an owner gets a link to the tab and an admin does not', async () => {
        const { env, admin, owner } = await setup({ channel: false });
        const forOwner = await get(env, BASE, { cookie: owner.cookie });
        expect(forOwner.body).toContain('No Twitch channel is set. A system owner must set it on the <a href="/c/main/channel">Twitch channel tab</a>.');
        const forAdmin = await get(env, BASE, { cookie: admin.cookie });
        expect(forAdmin.body).toContain('No Twitch channel is set.');
        expect(forAdmin.body).not.toContain('href="/c/main/channel"');
    });

    test('with no account, the page says so and does not show the clip list', async () => {
        const { env, editor, admin } = await setup({ connect: false });
        const forEditor = await get(env, BASE, { cookie: editor.cookie });
        expect(forEditor.body).toContain('No Twitch account is connected for clips.');
        expect(forEditor.body).not.toContain('Recent clips');
        const forAdmin = await get(env, BASE, { cookie: admin.cookie });
        expect(forAdmin.body).toContain('Connect with Twitch');
        expect(forAdmin.body).not.toContain('Remove account');
    });

    test('an admin with an account connected sees only Remove', async () => {
        const { env, admin } = await setup();
        const { body } = await get(env, BASE, { cookie: admin.cookie });
        expect(body).toContain('action="/c/main/clip/remove"');
        expect(body).toContain('>Remove account</button>');
        expect(body).not.toContain('/clip/connect');
        expect(body).not.toContain('Connect');
        expect(body).not.toContain('Change');
        expect(body).not.toContain('add as my login');
    });

    test('without an account an admin sees both connect links, and the login warning that the second link points to', async () => {
        const { env, admin } = await setup({ connect: false });
        const { body } = await get(env, BASE, { cookie: admin.cookie });
        expect(body).toContain('<a class="button" href="/c/main/clip/connect" hx-boost="false">Connect with Twitch</a>');
        expect(body).toContain('href="/c/main/clip/connect-and-login" hx-boost="false" aria-describedby="add-login-warning"');
        expect(body).toContain('>Connect and add as my login</a>');
        expect(body).toContain('<p class="muted" id="add-login-warning">');
        expect(body).toContain('That Twitch account can then sign in to this portal as you. Use it only for an account that you control.');
        expect(body.indexOf('id="add-login-warning"')).toBeLessThan(body.indexOf('href="/c/main/clip/connect-and-login"'));
        expect(body).toContain('To use another account, sign out of twitch.tv first.');
        expect(body).not.toContain('Remove account');
    });

    test('the length input shows the range', async () => {
        const { env, admin } = await setup();
        expect((await get(env, BASE, { cookie: admin.cookie })).body).toContain('Clip length in seconds (5 to 60)');
    });

    test.each([
        ['the encryption key', { TOKEN_ENCRYPTION_KEY: undefined }],
        ['the Twitch app', { TWITCH_CLIENT_SECRET: undefined }],
    ])('without %s, managers see the setup message and no buttons', async (name, overrides) => {
        const { env, admin } = await setup({ connect: false, env: overrides });
        const { body } = await get(env, BASE, { cookie: admin.cookie });
        expect(body).toContain('A system owner must finish the setup first, including TOKEN_ENCRYPTION_KEY (setup step g).');
        expect(body).not.toContain('/clip/connect');
    });

    describe('the key maker', () => {
        const SETUP = 'A system owner must finish the setup first, including TOKEN_ENCRYPTION_KEY (setup step g).';

        test('a system owner without the key sees the key maker', async () => {
            const { env, owner } = await setup({ connect: false, env: { TOKEN_ENCRYPTION_KEY: undefined } });
            const { body } = await get(env, BASE, { cookie: owner.cookie });
            expect(body).toContain(SETUP);
            expect(body).toMatch(/<button[^>]*data-make-key[^>]*hidden/);
            expect(body).toMatch(/<div[^>]*data-key-result[^>]*hidden/);
            expect(body).toContain('openssl rand -base64 32');
        });

        test('an admin who is not a system owner does not see the key maker', async () => {
            const { env, admin } = await setup({ connect: false, env: { TOKEN_ENCRYPTION_KEY: undefined } });
            const { body } = await get(env, BASE, { cookie: admin.cookie });
            expect(body).toContain(SETUP);
            expect(body).not.toContain('data-make-key');
            expect(body).not.toContain('openssl rand');
        });

        test('a system owner does not see it when only the Twitch app is missing', async () => {
            const { env, owner } = await setup({ connect: false, env: { TWITCH_CLIENT_SECRET: undefined } });
            const { body } = await get(env, BASE, { cookie: owner.cookie });
            expect(body).toContain(SETUP);
            expect(body).not.toContain('data-make-key');
        });
    });

    test('shows a warning for each problem, and none without one', async () => {
        const { env, editor } = await setup();
        expect((await get(env, BASE, { cookie: editor.cookie })).body).not.toContain('class="banner"');
        await setProblem(env, 'token');
        expect((await get(env, BASE, { cookie: editor.cookie })).body).toContain('<p class="banner">The Twitch account for clips must be connected again. Until then, !clip does not work. Remove the account, then connect it again.</p>');
        await setProblem(env, 'forbidden');
        expect((await get(env, BASE, { cookie: editor.cookie })).body).toContain("<p class=\"banner\">Twitch refused the last clip. The channel may have turned clips off or limited them to followers or subscribers, or the connected account may be banned or timed out in the channel. Check the channel&#39;s clip settings on Twitch and the account&#39;s status in the channel, or remove the account and connect a different one.</p>");
    });
});

describe('connecting', () => {
    test('/connect and /connect-and-login start the Twitch flow for managers when no account is connected', async () => {
        const { env, admin, owner } = await setup({ connect: false });
        for (const who of [admin, owner]) {
            for (const [path, addLogin] of [['/connect', false], ['/connect-and-login', true]]) {
                const { response } = await get(env, `${BASE}${path}`, { cookie: who.cookie, headers: FROM_PORTAL });
                expect(response.status).toBe(302);
                const location = new URL(response.headers.get('Location'));
                expect(location.origin + location.pathname).toBe('https://id.twitch.tv/oauth2/authorize');
                expect(location.searchParams.get('scope')).toBe('clips:edit');
                expect(location.searchParams.get('force_verify')).toBe('true');
                const saved = JSON.parse(decodeURIComponent(response.headers.getSetCookie()[0].split(';')[0].split('=')[1]));
                expect(saved.clip).toEqual({ communityId: 'main', userId: who.user.id, addLogin });
                expect(saved.link).toBe(null);
            }
        }
    });

    test('without setup, it redirects back with an error', async () => {
        const { env, admin } = await setup({ connect: false, env: { TOKEN_ENCRYPTION_KEY: undefined } });
        const posted = await get(env, `${BASE}/connect`, { cookie: admin.cookie, headers: FROM_PORTAL });
        await expectErrorRedirect(env, admin.cookie, posted, BASE, 'A system owner must finish the setup first, including TOKEN_ENCRYPTION_KEY (setup step g).');
    });

    test.each([['/connect'], ['/connect-and-login']])('%s is refused when an account is connected, and nothing starts', async (path) => {
        const { env, admin } = await setup();
        const posted = await get(env, `${BASE}${path}`, { cookie: admin.cookie, headers: FROM_PORTAL });
        expect(posted.response.headers.getSetCookie().some((line) => line.startsWith('__Host-oauth='))).toBe(false);
        await expectErrorRedirect(env, admin.cookie, posted, BASE, 'A Twitch account is already connected. Remove it first.');
        expect((await getClipSettings(env.DB, 'main')).account.displayName).toBe('Clipper');
    });

    describe('where the request comes from', () => {
        test.each([
            ['another site', { 'Sec-Fetch-Site': 'cross-site' }],
            ['a sibling site', { 'Sec-Fetch-Site': 'same-site' }],
            ['an address typed in the browser', { 'Sec-Fetch-Site': 'none' }],
            ['a different Referer without Sec-Fetch-Site', { Referer: 'https://evil.test/page' }],
            ['the portal Origin without Sec-Fetch-Site or Referer', { Origin: 'https://admin.example.com' }],
            ['no headers at all', {}],
            ['a cross-site request that also claims a portal Referer', { 'Sec-Fetch-Site': 'cross-site', Referer: 'https://admin.example.com/c/main/clip' }],
        ['a portal Referer without Sec-Fetch-Site', { Referer: 'https://admin.example.com/c/main/clip' }],
        ])('is refused for %s', async (name, headers) => {
            const { env, admin } = await setup({ connect: false });
            const posted = await get(env, `${BASE}/connect`, { cookie: admin.cookie, headers });
            expect(posted.response.headers.getSetCookie().some((line) => line.startsWith('__Host-oauth='))).toBe(false);
            await expectErrorRedirect(env, admin.cookie, posted, BASE, 'Use the buttons on this page to connect a Twitch account.');
        });

        test('is accepted for Sec-Fetch-Site same-origin', async () => {
            const { env, admin } = await setup({ connect: false });
            const { response } = await get(env, `${BASE}/connect-and-login`, { cookie: admin.cookie, headers: FROM_PORTAL });
            expect(new URL(response.headers.get('Location')).host).toBe('id.twitch.tv');
        });
    });
});

describe('remove', () => {
    test('says that the login stays when the removed account is also a login of the user', async () => {
        const { env, admin } = await setup();
        await addLoginRow(env.DB, admin.user.id, 'twitch', '99', 'Clipper');
        network.use(twitchRevokeHandler());
        const posted = await post(env, `${BASE}/remove`, { cookie: admin.cookie });
        const followed = await followRedirect(env, admin.cookie, posted);
        expect(followed.body).toContain(flashHtml('success', 'Account and clips removed. To be sure it has no access, also disconnect the app in Twitch Connections settings. The Twitch login on your portal account stays. You can unlink it on the Account page.'));
        expect(await count(env, 'logins', "provider_user_id = '99'")).toBe(1);
    });

    test('does not mention the login when the removed account is not a login of the user', async () => {
        const { env, admin } = await setup();
        await addLoginRow(env.DB, admin.user.id, 'twitch', '98', 'Someone');
        network.use(twitchRevokeHandler());
        const posted = await post(env, `${BASE}/remove`, { cookie: admin.cookie });
        const followed = await followRedirect(env, admin.cookie, posted);
        expect(followed.body).not.toContain('login on your portal account');
    });

    test('revokes the token, forgets the account, deletes the saved clips, and shows a message', async () => {
        const { env, admin } = await setup();
        await addClip(env, 'ClipOne');
        const calls = [];
        network.use(twitchRevokeHandler({}, calls));
        const posted = await post(env, `${BASE}/remove`, { cookie: admin.cookie });
        const followed = await followRedirect(env, admin.cookie, posted);
        expect(followed.location).toBe(BASE);
        expect(followed.body).toContain(flashHtml('success', 'Account and clips removed. To be sure it has no access, also disconnect the app in Twitch Connections settings.'));
        expect(followed.body).toContain('No Twitch account is connected for clips.');
        expect(followed.body).not.toContain('Recent clips');
        expect(calls.map((call) => new URLSearchParams(call.body).get('token'))).toEqual(['the-access-token', 'the-refresh-token']);
        expect(calls[0].url).toBe(REVOKE_URL);
        expect((await getClipSettings(env.DB, 'main')).account).toBe(null);
        expect(await count(env, 'clips', "community_id = 'main'")).toBe(0);
    });

    test('after Remove, the connect buttons show again', async () => {
        const { env, admin } = await setup();
        network.use(twitchRevokeHandler());
        await post(env, `${BASE}/remove`, { cookie: admin.cookie });
        const { body } = await get(env, BASE, { cookie: admin.cookie });
        expect(body).toContain('>Connect with Twitch</a>');
        expect(body).not.toContain('Remove account');
    });
});

describe('while Clips is off', () => {
    async function turnOff(env) {
        await env.DB.prepare('DELETE FROM community_features').run();
    }

    test('the page opens, says Clips is off, shows Remove, and hides the length input and the connect buttons', async () => {
        const { env, admin } = await setup();
        await turnOff(env);
        const { response, body } = await get(env, BASE, { cookie: admin.cookie });
        expect(response.status).toBe(200);
        expect(body).toContain('Clips is off for this community');
        expect(body).toContain('You can still remove the Twitch account.');
        expect(body).toContain('action="/c/main/clip/remove"');
        expect(body).not.toContain('name="duration"');
        expect(body).toContain('Clips are 30 seconds long.');
        expect(body).toContain('Viewers can set the clip title.');
        expect(body).not.toContain('type="checkbox"');
    });

    test('while viewer titles are off, the read-only page says so', async () => {
        const { env, admin } = await setup();
        await saveClipSettings(env.DB, 'main', { duration: '30', viewerTitles: false });
        await turnOff(env);
        expect((await get(env, BASE, { cookie: admin.cookie })).body).toContain('Viewers cannot set the clip title.');
    });

    test('with no account, an admin sees the banner without the Remove note', async () => {
        const { env, admin } = await setup({ connect: false });
        await turnOff(env);
        const { body } = await get(env, BASE, { cookie: admin.cookie });
        expect(body).toContain('Clips is off for this community');
        expect(body).not.toContain('You can still remove the Twitch account.');
    });

    test('an editor sees the banner and no forms', async () => {
        const { env, editor } = await setup();
        await turnOff(env);
        const { response, body } = await get(env, BASE, { cookie: editor.cookie });
        expect(response.status).toBe(200);
        expect(body).toContain('Clips is off for this community');
        expect(body).not.toContain('You can still remove the Twitch account.');
        expect(body).not.toContain('<form hx-disabled-elt="find button" method="post" action="/c/main/clip');
        expect(body).not.toContain('name="duration"');
        expect(body).not.toContain('/clip/connect');
    });

    test.each([
        ['token', 'The Twitch account for clips must be connected again. Until then, !clip does not work. Remove the account. You can connect an account again after Clips is turned on.'],
        ['forbidden', 'Twitch refused the last clip. The channel may have turned clips off or limited them to followers or subscribers, or the connected account may be banned or timed out in the channel. Remove the account. You can connect an account again after Clips is turned on.'],
    ])('the %s problem banner does not tell people to connect an account', async (problem, text) => {
        const { env, admin } = await setup();
        await setProblem(env, problem);
        await turnOff(env);
        const { body } = await get(env, BASE, { cookie: admin.cookie });
        expect(body).toContain(text);
        expect(body).not.toContain('connect it again');
        expect(body).not.toContain('connect a different one');
    });

    test('the clip table has no Edit column, and the watch links stay', async () => {
        const { env, admin } = await setup();
        await addClip(env, 'ClipOne');
        await turnOff(env);
        mockClips([twitchClip()]);
        const { body } = await get(env, BASE, { cookie: admin.cookie });
        expect(body).toContain('Recent clips');
        expect(body).toContain('>Watch<');
        expect(body).not.toContain('<th>Edit</th>');
        expect(body).not.toContain('Only Clipper can edit this clip.');
        expect(body).not.toContain('aria-disabled');
    });

    test('with no account, the page shows no connect buttons', async () => {
        const { env, admin } = await setup({ connect: false });
        await turnOff(env);
        const { response, body } = await get(env, BASE, { cookie: admin.cookie });
        expect(response.status).toBe(200);
        expect(body).not.toContain('/clip/connect');
    });

    test('Remove works, and revokes the token', async () => {
        const { env, admin } = await setup();
        await turnOff(env);
        const calls = [];
        network.use(twitchRevokeHandler({}, calls));
        const posted = await post(env, `${BASE}/remove`, { cookie: admin.cookie });
        expect(posted.response.status).toBe(303);
        expect(calls).toHaveLength(2);
        expect((await getClipSettings(env.DB, 'main')).account).toBe(null);
    });

    test('settings and connect are refused with 404', async () => {
        const { env, admin } = await setup({ connect: false });
        await turnOff(env);
        expect((await post(env, `${BASE}/settings`, { cookie: admin.cookie, form: { duration: '20' } })).response.status).toBe(404);
        for (const path of ['/connect', '/connect-and-login']) {
            expect((await get(env, `${BASE}${path}`, { cookie: admin.cookie, headers: FROM_PORTAL })).response.status, path).toBe(404);
        }
        expect((await getClipSettings(env.DB, 'main')).duration).toBe(30);
    });

    test('another path under the feature is a 404', async () => {
        const { env, admin } = await setup();
        await turnOff(env);
        expect((await get(env, `${BASE}/other`, { cookie: admin.cookie })).response.status).toBe(404);
    });

    test('editors still cannot remove the account', async () => {
        const { env, editor } = await setup();
        await turnOff(env);
        expect((await post(env, `${BASE}/remove`, { cookie: editor.cookie })).response.status).toBe(403);
    });
});

describe('clip settings', () => {
    test('an admin sees the input with its limits and the saved value', async () => {
        const { env, admin } = await setup();
        await saveClipSettings(env.DB, 'main', { duration: '45', viewerTitles: true });
        const { body } = await get(env, BASE, { cookie: admin.cookie });
        const input = inputTag(body, 'clip-length');
        expect(input).toContain('type="number"');
        expect(input).toContain('min="5"');
        expect(input).toContain('max="60"');
        expect(input).toContain('step="1"');
        expect(input).toContain('value="45"');
    });

    test('the viewer titles checkbox is checked by default, and unchecked once the setting is off', async () => {
        const { env, admin } = await setup();
        const checkbox = (body) => body.match(/<input[^>]*name="viewerTitles"[^>]*>/)[0];
        const on = await get(env, BASE, { cookie: admin.cookie });
        expect(checkbox(on.body)).toContain('type="checkbox"');
        expect(checkbox(on.body)).toContain('checked');
        expect(on.body).toContain('Let viewers set the clip title');
        expect(on.body).toContain('Twitch checks titles with AutoMod.');
        await saveClipSettings(env.DB, 'main', { duration: '30', viewerTitles: false });
        const off = await get(env, BASE, { cookie: admin.cookie });
        expect(checkbox(off.body)).not.toContain('checked');
    });

    test('saving with the checkbox missing turns viewer titles off, and saving with it turns them on', async () => {
        const { env, owner } = await setup();
        const off = await post(env, `${BASE}/settings`, { cookie: owner.cookie, form: { duration: '20' } });
        const followedOff = await followRedirect(env, owner.cookie, off);
        expect(followedOff.body).toContain(flashHtml('success', 'Clips are now 20 seconds long. Viewers cannot set the clip title.'));
        expect(await getClipSettings(env.DB, 'main')).toMatchObject({ duration: 20, viewerTitles: false });
        const on = await post(env, `${BASE}/settings`, { cookie: owner.cookie, form: { duration: '20', viewerTitles: 'on' } });
        const followedOn = await followRedirect(env, owner.cookie, on);
        expect(followedOn.body).toContain(flashHtml('success', 'Clips are now 20 seconds long. Viewers can set the clip title.'));
        expect((await getClipSettings(env.DB, 'main')).viewerTitles).toBe(true);
    });

    test('saves a valid length and shows a message', async () => {
        const { env, owner } = await setup();
        const posted = await post(env, `${BASE}/settings`, { cookie: owner.cookie, form: { duration: '20', viewerTitles: 'on' } });
        const followed = await followRedirect(env, owner.cookie, posted);
        expect(followed.location).toBe(BASE);
        expect(followed.body).toContain(flashHtml('success', 'Clips are now 20 seconds long. Viewers can set the clip title.'));
        expect((await getClipSettings(env.DB, 'main')).duration).toBe(20);
    });

    test('a length that is not allowed shows the field error, keeps the input, and saves nothing', async () => {
        const { env, admin } = await setup();
        for (const typed of ['4', '61', 'abc', '']) {
            const { response, body } = await post(env, `${BASE}/settings`, { cookie: admin.cookie, form: { duration: typed } });
            expect(response.status, typed).toBe(400);
            expectFieldError(body, { ...LENGTH_FIELD, message: 'The clip length must be a whole number from 5 to 60 seconds.' });
            expect(inputTag(body, 'clip-length'), typed).toContain(`value="${typed}"`);
            expect(body.match(/<input[^>]*name="viewerTitles"[^>]*>/)[0]).not.toContain('checked');
        }
        expect(await getClipSettings(env.DB, 'main')).toMatchObject({ duration: 30, viewerTitles: true });
    });
});

describe('recent clips', () => {
    test('with no clips, says so and does not call Twitch', async () => {
        const { env, editor } = await setup();
        const calls = mockClips([]);
        const { body } = await get(env, BASE, { cookie: editor.cookie });
        expect(body).toContain('No clips in the last 24 hours.');
        expect(calls).toHaveLength(0);
    });

    test('lists the clips with one Twitch request, and drops clips that Twitch no longer has', async () => {
        const { env, editor } = await setup();
        await addClip(env, 'ClipOne');
        await addClip(env, 'Gone');
        const calls = mockClips([twitchClip()]);
        const { body } = await get(env, BASE, { cookie: editor.cookie });
        expect(calls).toHaveLength(1);
        expect(new URL(calls[0].url).searchParams.getAll('id').sort()).toEqual(['ClipOne', 'Gone']);
        expect(calls[0].headers.get('authorization')).toBe('Bearer the-access-token');
        expect(body).toContain('Twitch title');
        expect(body).toContain('Viewer');
        expect(body).toContain('<img src="https://static-cdn.jtvnw.net/twitch-clips-thumbnails-prod/ClipOne/preview.jpg" alt=""');
        expect(body).toContain('href="https://clips.twitch.tv/ClipOne"');
        expect(body).toContain('href="https://www.twitch.tv/videos/1234567?t=1h2m5s"');
        expect(body).toContain('Past broadcast');
        expect(body).not.toContain('Gone');
    });

    test('uses the stored title, then "(no name)", when Twitch has no title', async () => {
        const { env, editor } = await setup();
        await addClip(env, 'ClipOne');
        await addClip(env, 'ClipTwo', { title: null });
        mockClips([twitchClip({ title: null }), twitchClip({ id: 'ClipTwo', title: '' })]);
        const { body } = await get(env, BASE, { cookie: editor.cookie });
        expect(body).toContain('Stored title');
        expect(body).toContain('(no name)');
    });

    test('shows no link or image when Twitch gives no URL from an expected host', async () => {
        const { env, editor } = await setup();
        await addClip(env, 'ClipOne');
        mockClips([twitchClip({
            url: 'https://evil.test/ClipOne',
            thumbnail_url: 'http://static-cdn.jtvnw.net/x.jpg',
            video_id: '12ab',
        })]);
        const { body } = await get(env, BASE, { cookie: editor.cookie });
        expect(body).toContain('Twitch title');
        expect(body).not.toContain('evil.test');
        expect(body).not.toContain('http://');
        expect(body).not.toContain('<img');
        expect(body).not.toMatch(/<a href="[^"]*">(Watch|Past broadcast)/);
    });

    test('puts a dot between Watch and Past broadcast that screen readers skip', async () => {
        const { env, editor } = await setup();
        await addClip(env, 'ClipOne');
        mockClips([twitchClip()]);
        const { body } = await get(env, BASE, { cookie: editor.cookie });
        expect(body).toMatch(/>Watch<span class="visually-hidden"> clip Twitch title<\/span><\/a><span aria-hidden="true"> · <\/span><a href="https:\/\/www\.twitch\.tv\/videos\/1234567\?t=1h2m5s">Past broadcast/);
    });

    test('the table is named by the Recent clips heading', async () => {
        const { env, editor } = await setup();
        await addClip(env, 'ClipOne');
        mockClips([twitchClip()]);
        const { body } = await get(env, BASE, { cookie: editor.cookie });
        expect(body).toContain('<h2 id="recent-clips">Recent clips</h2>');
        expect(body).toContain('<table aria-labelledby="recent-clips">');
    });

    test('when no clip is left after Twitch answers, says there are no clips', async () => {
        const { env, editor } = await setup();
        await addClip(env, 'Gone');
        mockClips([]);
        const { body } = await get(env, BASE, { cookie: editor.cookie });
        expect(body).toContain('<p>No clips in the last 24 hours.</p>');
        expect(body).not.toContain('<table');
    });

    test('Edit is a link for the portal user with the connected Twitch account as a login', async () => {
        const { env, editor } = await setup();
        await addLoginRow(env.DB, editor.user.id, 'twitch', '99', 'Clipper');
        await addClip(env, 'ClipOne');
        mockClips([twitchClip()]);
        const { body } = await get(env, BASE, { cookie: editor.cookie });
        expect(body).toContain('<a class="button secondary small" href="https://clips.twitch.tv/ClipOne/edit">Edit');
        expect(body).not.toContain('aria-disabled');
        expect(body).not.toContain('can edit these clips');
    });

    test('Edit is greyed with a tooltip for everyone else, and stays focusable', async () => {
        const { env, editor, admin } = await setup();
        // A Twitch login for another account does not count.
        await addLoginRow(env.DB, admin.user.id, 'twitch', '98', 'Someone');
        await addClip(env, 'ClipOne');
        mockClips([twitchClip()]);
        for (const who of [editor, admin]) {
            const { body } = await get(env, BASE, { cookie: who.cookie });
            expect(body).not.toContain('/edit"');
            expect(body).toContain('aria-disabled="true"');
            expect(body).not.toMatch(/ disabled[ =>]/);
            expect(body).toMatch(/<button type="button"[^>]*aria-describedby="chip-tip-[0-9a-f]+"/);
            expect(body).toMatch(/role="tooltip" id="chip-tip-[0-9a-f]+" class="chip-tip" popover="manual">Only Clipper can edit this clip\.</);
            expect(body).not.toContain('can edit these clips');
        }
    });

    test('the connected user has no Edit link for a clip that has no edit URL', async () => {
        const { env, editor } = await setup();
        await addLoginRow(env.DB, editor.user.id, 'twitch', '99', 'Clipper');
        await addClip(env, 'ClipOne', { editUrl: null });
        mockClips([twitchClip()]);
        const { body } = await get(env, BASE, { cookie: editor.cookie });
        expect(body).toContain('This clip has no edit link.');
        expect(body).not.toContain('Only Clipper');
    });

    test('asks Twitch about the 100 newest clips only, in one request', async () => {
        const { env, editor } = await setup();
        // Clip0 is the newest. Clip100 is the oldest.
        const statements = [];
        for (let index = 0; index <= 100; index++) {
            statements.push(
                env.DB
                    .prepare("INSERT INTO clips (community_id, clip_id, created_at) VALUES ('main', ?, datetime('now', ?))")
                    .bind(`Clip${index}`, `-${index + 1} minutes`)
            );
        }
        await env.DB.batch(statements);
        const calls = mockClips([]);
        await get(env, BASE, { cookie: editor.cookie });
        expect(calls).toHaveLength(1);
        const ids = new URL(calls[0].url).searchParams.getAll('id');
        expect(ids).toHaveLength(100);
        expect(ids[0]).toBe('Clip0');
        expect(ids).not.toContain('Clip100');
    });

    test('escapes the stored title, the requester, and the Twitch title', async () => {
        const { env, editor } = await setup();
        const attack = '<script>alert(1)</script>';
        await addClip(env, 'ClipOne', { title: attack, requestedBy: attack });
        await addClip(env, 'ClipTwo', { title: attack, requestedBy: attack });
        mockClips([twitchClip({ title: attack }), twitchClip({ id: 'ClipTwo', title: null })]);
        const { body } = await get(env, BASE, { cookie: editor.cookie });
        expect(body).not.toContain('<script>alert');
        expect(body).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    });

    test('a Twitch failure shows a message and the rest of the page still works', async () => {
        const { env, editor } = await setup();
        quietErrors();
        await addClip(env, 'ClipOne');
        network.use(http.get(CLIPS_URL, () => HttpResponse.json({}, { status: 500 })));
        const { response, body } = await get(env, BASE, { cookie: editor.cookie });
        expect(response.status).toBe(200);
        expect(body).toContain('Twitch did not answer, so the clip list is not shown.');
        expect(body).toContain('Clips are made by the Twitch account');
    });

    test('a token that must be connected again says so, and makes no request', async () => {
        const { env, editor } = await setup();
        await addClip(env, 'ClipOne');
        await setProblem(env, 'token');
        const calls = mockClips([twitchClip()]);
        const { body } = await get(env, BASE, { cookie: editor.cookie });
        expect(body).toContain('<p>The Twitch account must be connected again, so the clip list is not shown.</p>');
        expect(body).not.toContain('Twitch did not answer');
        expect(calls).toHaveLength(0);
    });

    test('a missing setup says so, and makes no request', async () => {
        const { env, editor } = await setup();
        await addClip(env, 'ClipOne');
        const calls = mockClips([twitchClip()]);
        const { body } = await get({ ...env, TOKEN_ENCRYPTION_KEY: undefined }, BASE, { cookie: editor.cookie });
        expect(body).toContain('The setup is not finished, so the clip list is not shown.');
        expect(calls).toHaveLength(0);
    });

    test('tokens that cannot be decrypted say the setup is not finished, and do not mark the account', async () => {
        const { env, editor } = await setup();
        quietErrors();
        await addClip(env, 'ClipOne');
        await env.DB.prepare("UPDATE clip_settings SET token_ciphertext = 'garbage'").run();
        const { body } = await get(env, BASE, { cookie: editor.cookie });
        expect(body).toContain('The setup is not finished, so the clip list is not shown.');
        expect((await getClipSettings(env.DB, 'main')).problem).toBeNull();
    });
});
