import { describe, expect, test, vi } from 'vitest';
import { network } from '../../network.js';
import { count, expectFieldError, expectErrorRedirect, flashHtml, followRedirect, get, inputTag, makePortalEnv, post, signIn } from '../../helpers/portal.js';
import { createCommunity } from '../../helpers/communities.js';
import { twitchTokenHandler, twitchUsersHandler } from '../../helpers/provider-api.js';
import { getTwitchChannel, setTwitchChannel } from '../../../src/portal/store/communities.js';

const PATH = '/c/main/channel';
const FIELD = { inputId: 'twitch-channel', label: 'Twitch channel name' };

async function setup(envOverrides = {}) {
    const env = makePortalEnv(envOverrides);
    await createCommunity(env.DB, 'main');
    const { cookie } = await signIn(env, { owner: true });
    return { env, cookie };
}

// Twitch answers a Get Users request by login from `users` (login -> { id, display_name }).
function mockTwitch(users, calls = []) {
    network.use(
        twitchTokenHandler(),
        twitchUsersHandler({
            json: (request) => {
                const login = new URL(request.url).searchParams.get('login');
                return { data: login in users ? [{ login, ...users[login] }] : [] };
            },
        }, calls)
    );
    return calls;
}

function quietErrors() {
    return vi.spyOn(console, 'error').mockImplementation(() => {});
}

describe('access', () => {
    test('an owner sees the tab, and the other roles get 403 on every route', async () => {
        const env = makePortalEnv();
        await createCommunity(env.DB, 'main');
        const owner = await signIn(env, { owner: true });
        const admin = await signIn(env, { roles: { main: 'admin' } });
        const editor = await signIn(env, { roles: { main: 'editor' } });
        const ownerPage = await get(env, '/c/main', { cookie: owner.cookie });
        expect(ownerPage.body).toContain('href="/c/main/channel"');
        for (const who of [admin, editor]) {
            expect((await get(env, '/c/main', { cookie: who.cookie })).body).not.toContain('href="/c/main/channel"');
            expect((await get(env, PATH, { cookie: who.cookie })).response.status).toBe(403);
            expect((await post(env, PATH, { cookie: who.cookie, form: { channel: 'night' } })).response.status).toBe(403);
            expect((await post(env, `${PATH}/remove`, { cookie: who.cookie })).response.status).toBe(403);
        }
        expect(await getTwitchChannel(env.DB, 'main')).toBe(null);
    });

    test('a user who cannot open the community gets 404', async () => {
        const { env } = await setup();
        const { cookie } = await signIn(env, { roles: {} });
        expect((await get(env, PATH, { cookie })).response.status).toBe(404);
    });
});

describe('showing the tab', () => {
    test('without a channel, it says so, has the form, and has no Remove button', async () => {
        const { env, cookie } = await setup();
        const { response, body } = await get(env, PATH, { cookie });
        expect(response.status).toBe(200);
        expect(body).toContain('No Twitch channel is set.');
        expect(body).toContain('Twitch channel name');
        expect(body).not.toContain('Remove Twitch channel');
        expect(body).toContain('aria-current="page"');
        expect(body).toContain('Changing or removing the channel deletes the clips saved for the old channel.');
    });

    test('with a channel, it names the channel and has a Remove button', async () => {
        const { env, cookie } = await setup();
        await setTwitchChannel(env.DB, 'main', { id: '10', name: '<b>Night</b>' });
        const { body } = await get(env, PATH, { cookie });
        expect(body).toContain('This community&#39;s Twitch channel is &lt;b&gt;Night&lt;/b&gt;.');
        expect(body).toContain('action="/c/main/channel/remove"');
        expect(body).toContain('Remove Twitch channel');
    });
});

describe('saving', () => {
    test('it looks the channel up with an app token, stores it, and shows a success message', async () => {
        const { env, cookie } = await setup();
        const calls = mockTwitch({ night_bot: { id: '123', display_name: 'Night_Bot' } });
        const posted = await post(env, PATH, { cookie, form: { channel: '  @night_bot ' } });
        const followed = await followRedirect(env, cookie, posted);
        expect(followed.location).toBe(PATH);
        expect(followed.body).toContain(flashHtml('success', 'Twitch channel set to Night_Bot.'));
        expect(followed.body).toContain('This community&#39;s Twitch channel is Night_Bot.');
        expect(await getTwitchChannel(env.DB, 'main')).toEqual({ id: '123', name: 'Night_Bot' });
        const helix = calls.find((call) => call.url.includes('/helix/users'));
        expect(new URL(helix.url).searchParams.getAll('login')).toEqual(['night_bot']);
        expect(helix.headers.get('Authorization')).toBe('Bearer twitch-access-token');
    });

    test.each([
        ['empty', ''],
        ['too long', 'a'.repeat(26)],
        ['with a bad character', 'night-bot'],
        ['with two @', '@@night'],
        ['with a space', 'night bot'],
    ])('a name that is %s is a field error, and Twitch is not asked', async (label, typed) => {
        const { env, cookie } = await setup();
        const calls = mockTwitch({});
        const { response, body } = await post(env, PATH, { cookie, form: { channel: typed } });
        expect(response.status).toBe(400);
        expectFieldError(body, { ...FIELD, message: 'Use 1 to 25 letters, digits, or underscores.' });
        expect(inputTag(body, FIELD.inputId)).toContain(`value="${typed}"`);
        expect(calls.length).toBe(0);
    });

    test('a channel that does not exist is a field error that keeps the input', async () => {
        const { env, cookie } = await setup();
        mockTwitch({});
        const { response, body } = await post(env, PATH, { cookie, form: { channel: 'nobody_here' } });
        expect(response.status).toBe(400);
        expectFieldError(body, { ...FIELD, message: 'There is no Twitch channel with that name.' });
        expect(inputTag(body, FIELD.inputId)).toContain('value="nobody_here"');
        expect(await getTwitchChannel(env.DB, 'main')).toBe(null);
    });

    test('a channel of another community is a field error that names the community', async () => {
        const { env, cookie } = await setup();
        await env.DB.prepare("INSERT INTO communities (id, name, secret_hash) VALUES ('other', 'Other <Crew>', 'h2')").run();
        await setTwitchChannel(env.DB, 'other', { id: '123', name: 'Night' });
        mockTwitch({ night: { id: '123', display_name: 'Night' } });
        const { response, body } = await post(env, PATH, { cookie, form: { channel: 'night' } });
        expect(response.status).toBe(400);
        expectFieldError(body, { ...FIELD, message: 'That channel already belongs to the community Other &lt;Crew&gt;.' });
        expect(await getTwitchChannel(env.DB, 'main')).toBe(null);
    });

    test('Twitch not being set up gives an error message and no change', async () => {
        const { env, cookie } = await setup({ TWITCH_CLIENT_ID: '', TWITCH_CLIENT_SECRET: '' });
        const posted = await post(env, PATH, { cookie, form: { channel: 'night' } });
        await expectErrorRedirect(env, cookie, posted, PATH, 'Twitch did not answer. Try again.');
        expect(await getTwitchChannel(env.DB, 'main')).toBe(null);
    });

    test.each([
        ['a 500 from the lookup', () => [twitchTokenHandler(), twitchUsersHandler({ status: 500, json: {} })]],
        ['a 500 from the token request', () => [twitchTokenHandler({ status: 500, json: {} })]],
        ['an answer without a data list', () => [twitchTokenHandler(), twitchUsersHandler({ json: { data: 'no' } })]],
        ['a user with an unusable ID', () => [twitchTokenHandler(), twitchUsersHandler({ json: { data: [{ id: 'abc!', login: 'night', display_name: 'Night' }] } })]],
        ['a user with no name', () => [twitchTokenHandler(), twitchUsersHandler({ json: { data: [{ id: '123', login: '', display_name: '' }] } })]],
    ])('%s gives an error message and no change', async (label, handlers) => {
        const { env, cookie } = await setup();
        quietErrors();
        network.use(...handlers());
        const posted = await post(env, PATH, { cookie, form: { channel: 'night' } });
        await expectErrorRedirect(env, cookie, posted, PATH, 'Twitch did not answer. Try again.');
        expect(await getTwitchChannel(env.DB, 'main')).toBe(null);
    });
});

// Gives the communities "main" and "other" one saved clip each.
async function addClips(env) {
    await createCommunity(env.DB, 'other');
    for (const community of ['main', 'other']) {
        await env.DB.prepare('INSERT INTO clips (community_id, clip_id) VALUES (?, ?)').bind(community, `clip-of-${community}`).run();
    }
}

describe('the saved clips', () => {
    test('changing the channel deletes the clips of the community and no others', async () => {
        const { env, cookie } = await setup();
        await setTwitchChannel(env.DB, 'main', { id: '10', name: 'Night' });
        await addClips(env);
        mockTwitch({ day: { id: '20', display_name: 'Day' } });
        await post(env, PATH, { cookie, form: { channel: 'day' } });
        expect(await count(env, 'clips', "community_id = 'main'")).toBe(0);
        expect(await count(env, 'clips', "community_id = 'other'")).toBe(1);
    });

    test('saving the same channel again keeps the clips', async () => {
        const { env, cookie } = await setup();
        await setTwitchChannel(env.DB, 'main', { id: '10', name: 'Night' });
        await addClips(env);
        mockTwitch({ night: { id: '10', display_name: 'Night' } });
        await post(env, PATH, { cookie, form: { channel: 'night' } });
        expect(await count(env, 'clips', "community_id = 'main'")).toBe(1);
    });

    test('a change that is refused keeps the clips', async () => {
        const { env, cookie } = await setup();
        await setTwitchChannel(env.DB, 'main', { id: '10', name: 'Night' });
        await addClips(env);
        await setTwitchChannel(env.DB, 'other', { id: '20', name: 'Day' });
        mockTwitch({ day: { id: '20', display_name: 'Day' } });
        await post(env, PATH, { cookie, form: { channel: 'day' } });
        expect(await count(env, 'clips', "community_id = 'main'")).toBe(1);
    });

    test('removing the channel deletes the clips of the community and no others', async () => {
        const { env, cookie } = await setup();
        await setTwitchChannel(env.DB, 'main', { id: '10', name: 'Night' });
        await addClips(env);
        await post(env, `${PATH}/remove`, { cookie });
        expect(await count(env, 'clips', "community_id = 'main'")).toBe(0);
        expect(await count(env, 'clips', "community_id = 'other'")).toBe(1);
    });
});

describe('removing', () => {
    test('it clears the channel and shows a success message', async () => {
        const { env, cookie } = await setup();
        await setTwitchChannel(env.DB, 'main', { id: '10', name: 'Night' });
        const followed = await followRedirect(env, cookie, await post(env, `${PATH}/remove`, { cookie }));
        expect(followed.location).toBe(PATH);
        expect(followed.body).toContain(flashHtml('success', 'Twitch channel removed.'));
        expect(followed.body).toContain('No Twitch channel is set.');
        expect(await getTwitchChannel(env.DB, 'main')).toBe(null);
    });
});
