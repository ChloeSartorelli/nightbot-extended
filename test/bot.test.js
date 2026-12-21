import { describe, expect, onTestFinished, test, vi } from 'vitest';
import { env } from 'cloudflare:workers';
import { createBot } from '../src/bot.js';
import { actions as defaultActions } from '../src/features/index.js';
import { InvalidUsageError } from '../src/features/errors.js';
import { FEATURE_OFF_MESSAGE } from '../src/features/settings.js';
import { SECRET, OTHER_SECRET, createCommunity, enableFeature } from './helpers/communities.js';

async function makeEnv() {
    const db = env.DB;
    // A test can call this more than once. Start from an empty table each time.
    await db.prepare('DELETE FROM communities').run();
    await createCommunity(db, 'main', SECRET);
    await createCommunity(db, 'other', OTHER_SECRET);
    // Features start off. Turn on the stub feature and quotes for the main community.
    await enableFeature(db, 'main', 'testing');
    await enableFeature(db, 'main', 'quotes');
    return { DB: db };
}

function makeRequest(query = 'action=test', { path = `/${SECRET}/run`, method = 'GET', user, channel } = {}) {
    const headers = {};
    if (user) {
        headers['Nightbot-User'] = user;
    }
    if (channel) {
        headers['Nightbot-Channel'] = channel;
    }
    return new Request(`https://bot.example.com${path}?${query}`, { method, headers });
}

function providerHeader(provider, userLevel = 'everyone') {
    return `name=night&displayName=Night&provider=${provider}&providerId=1&userLevel=${userLevel}`;
}

function userHeader(userLevel) {
    return providerHeader('twitch', userLevel);
}

// A stub action that belongs to the 'testing' feature.
function stub(run, { modOnly = false, featureId = 'testing' } = {}) {
    return { modOnly, featureId, run };
}

function stubActions(overrides = {}) {
    return {
        test: stub(async () => 'ok'),
        secret: stub(async () => 'secret ok', { modOnly: true }),
        ...overrides,
    };
}

async function call(request, { env, actions = stubActions() } = {}) {
    const response = await createBot(actions).fetch(request, env ?? await makeEnv());
    return { response, body: await response.text() };
}

function silenceConsole() {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
}

test('run receives the environment, the database, the community, the params, and the user', async () => {
    silenceConsole();
    let received;
    const testEnv = await makeEnv();
    testEnv.EXTRA = 'extra-value';
    const actions = stubActions({ test: stub(async (args) => { received = args; return 'ok'; }) });
    await call(makeRequest('action=test&x=1', { user: userHeader('everyone') }), { env: testEnv, actions });
    expect(received.env).toBe(testEnv);
    expect(received.db).toBe(testEnv.DB);
    expect(received.community).toEqual({ id: 'main', name: 'Name of main' });
    expect(received.params.get('x')).toBe('1');
    expect(received.user.name).toBe('night');
});

test('replies are plain UTF-8 text', async () => {
    silenceConsole();
    const { response } = await call(makeRequest());
    expect(response.headers.get('Content-Type').toLowerCase()).toBe('text/plain; charset=utf-8');
});

test('only GET and HEAD are allowed, and other methods return 405 with an Allow header', async () => {
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
        const { response } = await call(makeRequest('action=test', { method }));
        expect(response.status, method).toBe(405);
        expect(response.headers.get('Allow'), method).toBe('GET, HEAD');
    }
});

test('HEAD works like GET', async () => {
    silenceConsole();
    const { response, body } = await call(makeRequest('action=test', { method: 'HEAD' }));
    expect(response.status).toBe(200);
    expect(body).toBe('');
});

test('wrong or malformed paths return 404 Not found', async () => {
    const paths = [
        '/short/run',
        `/${SECRET}`,
        `/${SECRET}/`,
        `/${SECRET}/other`,
        `/${SECRET}/run/extra`,
        `//${SECRET}/run`,
        '/',
        `/${SECRET}x/run`,
        `/${SECRET.slice(0, -1)}/run`,
        `/${SECRET.toUpperCase()}/run`,
    ];
    for (const path of paths) {
        const { response, body } = await call(makeRequest('action=test', { path }));
        expect(response.status, path).toBe(404);
        expect(body, path).toBe('Not found');
    }
});

test('a well-formed secret that no community has gets 404 Not found', async () => {
    const { response, body } = await call(makeRequest('action=test', { path: `/${'e'.repeat(64)}/run` }));
    expect(response.status).toBe(404);
    expect(body).toBe('Not found');
});

test('a secret that is not exactly 64 characters is rejected without a database lookup', async () => {
    const env = { DB: { prepare() { throw new Error('should not be called'); } } };
    for (const length of [1, 31, 32, 63, 65, 100]) {
        const { response, body } = await call(makeRequest('action=test', { path: `/${'a'.repeat(length)}/run` }), { env });
        expect(response.status, String(length)).toBe(404);
        expect(body).toBe('Not found');
    }
});

test('every bot response says not to sniff the content type', async () => {
    silenceConsole();
    const throwing = stubActions({ test: stub(async () => { throw new Error('boom'); }) });
    const bodies = [
        await call(makeRequest()),
        await call(makeRequest('action=test', { path: '/nope/run' })),
        await call(makeRequest('action=test', { path: `/${'b'.repeat(64)}/run` })),
        await call(makeRequest('action=test', { method: 'POST' })),
        await call(makeRequest('action=nope')),
        await call(makeRequest(), { actions: throwing }),
    ];
    for (const { response } of bodies) {
        expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    }
});

test('the secret picks the community the action receives', async () => {
    silenceConsole();
    const received = [];
    const actions = stubActions({
        test: stub(async ({ community }) => { received.push(community); return 'ok'; }),
    });
    const env = await makeEnv();
    await enableFeature(env.DB, 'other', 'testing');
    await call(makeRequest('action=test', { path: `/${SECRET}/run` }), { env, actions });
    await call(makeRequest('action=test', { path: `/${OTHER_SECRET}/run` }), { env, actions });
    expect(received.map((c) => c.id)).toEqual(['main', 'other']);
    expect(received[0].name).toBe('Name of main');
});

test('a community cannot be chosen with a query param', async () => {
    silenceConsole();
    let received;
    const actions = stubActions({
        test: stub(async ({ community }) => { received = community; return 'ok'; }),
    });
    await call(makeRequest('action=test&community=other&ns=other'), { actions });
    expect(received.id).toBe('main');
});

test('unknown or missing actions reply Unknown command.', async () => {
    silenceConsole();
    for (const query of ['', 'action=', 'action=nope', 'action=__proto__', 'action=toString', 'action=constructor']) {
        const { response, body } = await call(makeRequest(query));
        expect(response.status, query).toBe(200);
        expect(body, query).toBe('Unknown command.');
    }
});

test('an action of a feature that is off replies that the feature is not enabled', async () => {
    silenceConsole();
    const ran = vi.fn(async () => 'ok');
    const actions = stubActions({ test: stub(ran) });
    const env = await makeEnv();
    await env.DB.prepare("UPDATE community_features SET enabled = 0 WHERE feature_id = 'testing'").run();
    const { response, body } = await call(makeRequest('action=test'), { env, actions });
    expect(response.status).toBe(200);
    expect(body).toBe(FEATURE_OFF_MESSAGE);
    expect(ran).not.toHaveBeenCalled();
});

function twitchOnlyActions(run = async () => 'ok') {
    return stubActions({ test: { ...stub(run), platforms: ['twitch'] } });
}

test('a command with platforms runs when the channel and the user are on a listed platform', async () => {
    silenceConsole();
    const { response, body } = await call(makeRequest('action=test', { channel: providerHeader('twitch'), user: providerHeader('twitch') }), { actions: twitchOnlyActions() });
    expect(response.status).toBe(200);
    expect(body).toBe('ok');
});

test('a command with platforms runs from a timer, which has a channel and no user', async () => {
    silenceConsole();
    const { body } = await call(makeRequest('action=test', { channel: providerHeader('twitch') }), { actions: twitchOnlyActions() });
    expect(body).toBe('ok');
});

async function expectEmptyReply(requestOptions, label) {
    const ran = vi.fn(async () => 'ok');
    const { response, body } = await call(makeRequest('action=test', requestOptions), { actions: twitchOnlyActions(ran) });
    expect(response.status, label).toBe(200);
    expect(body, label).toBe('');
    expect(response.headers.get('X-Content-Type-Options'), label).toBe('nosniff');
    expect(ran, label).not.toHaveBeenCalled();
}

test('other platforms get an empty reply', async () => {
    silenceConsole();
    for (const provider of ['discord', 'youtube']) {
        await expectEmptyReply({ channel: providerHeader(provider) }, provider);
    }
});

test('an unknown platform gets an empty reply', async () => {
    silenceConsole();
    const channels = {
        'no channel header': undefined,
        'no provider': 'name=night&displayName=Night&providerId=1',
        'empty provider': 'name=night&provider=',
        'wrong case': providerHeader('Twitch'),
    };
    for (const [label, channel] of Object.entries(channels)) {
        await expectEmptyReply({ channel, user: providerHeader('twitch') }, label);
    }
});

test('both the channel and the user must be on a listed platform', async () => {
    silenceConsole();
    await expectEmptyReply({ channel: providerHeader('discord'), user: providerHeader('twitch') }, 'discord channel');
    await expectEmptyReply({ channel: providerHeader('twitch'), user: providerHeader('discord') }, 'discord user');
    await expectEmptyReply({ channel: providerHeader('twitch'), user: 'name=night&userLevel=everyone' }, 'user without provider');
});

test('the real clip command is refused on Discord and not refused on Twitch', async () => {
    silenceConsole();
    const env = await makeEnv();
    await enableFeature(env.DB, 'main', 'clip');
    // MSW fails any outbound request, so a refused call cannot make a clip.
    const discord = await call(makeRequest('action=clip', { channel: providerHeader('discord'), user: providerHeader('discord') }), { env, actions: defaultActions });
    expect(discord.response.status).toBe(200);
    expect(discord.body).toBe('');
    const twitch = await call(makeRequest('action=clip', { channel: providerHeader('twitch'), user: providerHeader('twitch') }), { env, actions: defaultActions });
    expect(twitch.body).toBe('This community has no Twitch channel yet. Ask a system owner to set it in Nightbot Extended.');
});

test('the platforms check comes before the feature-off check', async () => {
    silenceConsole();
    const env = await makeEnv();
    await env.DB.prepare("UPDATE community_features SET enabled = 0 WHERE feature_id = 'testing'").run();
    const { body } = await call(makeRequest('action=test', { channel: providerHeader('discord') }), { env, actions: twitchOnlyActions() });
    expect(body).toBe('');
});

test('the platforms check comes before the moderator check', async () => {
    silenceConsole();
    const actions = stubActions({ test: { ...stub(async () => 'ok', { modOnly: true }), platforms: ['twitch'] } });
    const { body } = await call(makeRequest('action=test', { channel: providerHeader('discord'), user: providerHeader('twitch') }), { actions });
    expect(body).toBe('');
});

test('a command without platforms runs on Discord', async () => {
    silenceConsole();
    const { body } = await call(makeRequest('action=test', { channel: providerHeader('discord') }));
    expect(body).toBe('ok');
});

test('a feature with no row is off', async () => {
    silenceConsole();
    const actions = stubActions({ test: stub(async () => 'ok', { featureId: 'nothing-saved' }) });
    expect((await call(makeRequest('action=test'), { actions })).body).toBe(FEATURE_OFF_MESSAGE);
});

test('the feature check comes before the moderator check', async () => {
    silenceConsole();
    const actions = stubActions({ secret: stub(async () => 'secret ok', { modOnly: true, featureId: 'nothing-saved' }) });
    const { body } = await call(makeRequest('action=secret', { user: userHeader('everyone') }), { actions });
    expect(body).toBe(FEATURE_OFF_MESSAGE);
});

test('a feature that is on for another community does not count', async () => {
    silenceConsole();
    const env = await makeEnv();
    const actions = stubActions({ test: stub(async () => 'ok', { featureId: 'only-other' }) });
    await enableFeature(env.DB, 'other', 'only-other');
    expect((await call(makeRequest('action=test'), { env, actions })).body).toBe(FEATURE_OFF_MESSAGE);
    const request = makeRequest('action=test', { path: `/${OTHER_SECRET}/run` });
    expect((await call(request, { env, actions })).body).toBe('ok');
});

test('modOnly actions allow owners and moderators', async () => {
    silenceConsole();
    for (const level of ['owner', 'moderator']) {
        const { body } = await call(makeRequest('action=secret', { user: userHeader(level) }));
        expect(body, level).toBe('secret ok');
    }
});

test('modOnly actions deny other levels and a missing header', async () => {
    silenceConsole();
    const denied = 'Only moderators can use that command.';
    for (const level of ['everyone', 'regular', 'subscriber', 'editor', '', 'OWNER']) {
        const { response, body } = await call(makeRequest('action=secret', { user: userHeader(level) }));
        expect(response.status, level).toBe(200);
        expect(body, level).toBe(denied);
    }
    const { body } = await call(makeRequest('action=secret'));
    expect(body).toBe(denied);
});

test('a command for everyone that throws InvalidUsageError gets its usage line', async () => {
    silenceConsole();
    const actions = stubActions({
        test: { ...stub(async () => { throw new InvalidUsageError(); }), usage: '!test <thing>' },
    });
    expect((await call(makeRequest('action=test'), { actions })).body).toBe('Usage: !test <thing>');
});

test('the moderator check runs before the usage reply', async () => {
    silenceConsole();
    const actions = stubActions({
        secret: { ...stub(async () => { throw new InvalidUsageError(); }, { modOnly: true }), usage: '!secret <thing>' },
    });
    // An everyone caller is denied. A moderator gets the usage line.
    const denied = await call(makeRequest('action=secret', { user: userHeader('everyone') }), { actions });
    expect(denied.body).toBe('Only moderators can use that command.');
    const allowed = await call(makeRequest('action=secret', { user: userHeader('moderator') }), { actions });
    expect(allowed.body).toBe('Usage: !secret <thing>');
});

test('the user level cannot be set from the query string', async () => {
    silenceConsole();
    const { body } = await call(makeRequest('action=secret&userLevel=owner', { user: userHeader('everyone') }));
    expect(body).toBe('Only moderators can use that command.');
});

test('non-modOnly actions run for everyone, with or without the header', async () => {
    silenceConsole();
    expect((await call(makeRequest('action=test', { user: userHeader('everyone') }))).body).toBe('ok');
    expect((await call(makeRequest('action=test'))).body).toBe('ok');
});

test('actions receive db, community, params and the parsed user', async () => {
    silenceConsole();
    let received;
    const actions = stubActions({
        test: stub(async (args) => { received = args; return 'ok'; }),
    });
    const env = await makeEnv();
    await call(makeRequest('action=test&text=hello+there', { user: userHeader('moderator') }), { env, actions });

    expect(received.db).toBe(env.DB);
    expect(received.community).toEqual({ id: 'main', name: 'Name of main' });
    expect(received.params.get('text')).toBe('hello there');
    expect(received.user.name).toBe('night');
    expect(received.user.displayName).toBe('Night');
    expect(received.user.userLevel).toBe('moderator');
});

test('actions receive a null user when the header is missing', async () => {
    silenceConsole();
    let received;
    const actions = stubActions({
        test: stub(async (args) => { received = args; return 'ok'; }),
    });
    await call(makeRequest(), { actions });
    expect(received.user).toBe(null);
});

test('long replies are capped at 380 characters with an ellipsis', async () => {
    silenceConsole();
    const actions = stubActions({ test: stub(async () => 'x'.repeat(1000)) });
    const { body } = await call(makeRequest(), { actions });
    expect(Array.from(body).length).toBe(380);
    expect(body.endsWith('…')).toBe(true);
});

test('replies of exactly 380 characters are not changed', async () => {
    silenceConsole();
    const text = 'x'.repeat(380);
    const actions = stubActions({ test: stub(async () => text) });
    const { body } = await call(makeRequest(), { actions });
    expect(body).toBe(text);
});

test('the reply cap counts code points so emoji are not split', async () => {
    silenceConsole();
    const actions = stubActions({ test: stub(async () => '🎉'.repeat(500)) });
    const { body } = await call(makeRequest(), { actions });
    expect(body).toBe('🎉'.repeat(379) + '…');
});

test('replies cannot ping Discord users, roles, channels, or everyone', async () => {
    silenceConsole();
    const text = 'Hi @everyone @HERE <@123> <@!124> <@&456> <#789> me@example.com';
    const actions = stubActions({ test: stub(async () => text) });
    const { body } = await call(makeRequest(), { actions });
    const zw = '\u200b';
    expect(body).toBe(`Hi @${zw}everyone @${zw}HERE <${zw}@123> <${zw}@!124> <${zw}@&456> <${zw}#789> me@example.com`);
});

test('thrown errors reply Something went wrong. and the error is logged without the secret', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const logs = vi.spyOn(console, 'log').mockImplementation(() => {});
    const thrown = new Error('boom');
    const actions = stubActions({ test: stub(async () => { throw thrown; }) });
    const { response, body } = await call(makeRequest(), { actions });

    expect(response.status).toBe(200);
    expect(body).toBe('Something went wrong.');
    expect(errors.mock.calls.length).toBe(1);
    expect(errors.mock.calls[0][1]).toMatchObject({ name: 'Error', message: 'boom' });
    for (const entry of [...errors.mock.calls, ...logs.mock.calls]) {
        for (const argument of entry) {
            expect(String(argument)).not.toContain(SECRET);
            expect(JSON.stringify(argument)).not.toContain(SECRET);
        }
    }
});

test('the error log does not contain the cause of an error', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const thrown = new Error('boom', { cause: { body: { access_token: 'leaked-token' } } });
    const actions = stubActions({ test: stub(async () => { throw thrown; }) });
    await call(makeRequest(), { actions });
    expect(JSON.stringify(errors.mock.calls)).not.toContain('leaked-token');
    expect(errors.mock.calls[0]).not.toContain(thrown);
});

test('a database failure replies Something went wrong.', async () => {
    silenceConsole();
    const env = { DB: { prepare() { throw new Error('db down'); } } };
    const { body } = await call(makeRequest(), { env });
    expect(body).toBe('Something went wrong.');
});

test('an action that returns a non-string is an error', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    for (const value of [undefined, null, 5, { a: 1 }]) {
        const actions = stubActions({ test: stub(async () => value) });
        const { body } = await call(makeRequest(), { actions });
        expect(body, String(value)).toBe('Something went wrong.');
    }
    expect(errors.mock.calls.length).toBe(4);
});

function loggedLine(logs) {
    expect(logs.mock.calls.length).toBe(1);
    expect(logs.mock.calls[0].length).toBe(1);
    return JSON.parse(logs.mock.calls[0][0]);
}

test('each request logs action, community and user details', async () => {
    const logs = vi.spyOn(console, 'log').mockImplementation(() => {});
    await call(makeRequest('action=test', { user: userHeader('moderator'), channel: providerHeader('discord') }));

    expect(loggedLine(logs)).toEqual({
        action: 'test',
        community: 'main',
        name: 'night',
        platform: 'discord',
        provider: 'twitch',
        userLevel: 'moderator',
    });
    expect(logs.mock.calls[0][0]).not.toContain(SECRET);
});

test('the log line has null user fields when the header is missing', async () => {
    const logs = vi.spyOn(console, 'log').mockImplementation(() => {});
    await call(makeRequest('action=test'));

    expect(loggedLine(logs)).toEqual({
        action: 'test',
        community: 'main',
        name: null,
        platform: null,
        provider: null,
        userLevel: null,
    });
});

test('the log line keeps only the first 64 characters of the action name', async () => {
    const logs = vi.spyOn(console, 'log').mockImplementation(() => {});
    await call(makeRequest(`action=${'a'.repeat(100)}`));
    expect(loggedLine(logs).action).toBe('a'.repeat(64));
});

test('a Nightbot-User header without a userLevel is denied for modOnly actions', async () => {
    silenceConsole();
    const { body } = await call(makeRequest('action=secret', { user: 'name=night&provider=twitch' }));
    expect(body).toBe('Only moderators can use that command.');
});

// Smoke test: the real registry is wired into the bot.

test('the real registry is wired in: a moderator adds a quote and everyone reads it', async () => {
    silenceConsole();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-06-15T00:00:00Z'));
    onTestFinished(() => vi.useRealTimers());
    const env = await makeEnv();
    const bot = createBot(defaultActions);
    const ask = async (query, level) => (await bot.fetch(makeRequest(query, { path: `/${SECRET}/run`, user: userHeader(level) }), env)).text();
    expect(await ask('action=addquote&text=hello', 'moderator')).toBe('Added quote #1.');
    expect(await ask('action=quote&id=1', 'everyone')).toBe('#1: "hello" - 2026');
});

test('the real registry replies that the feature is off when quotes is not enabled', async () => {
    silenceConsole();
    const env = await makeEnv();
    await env.DB.prepare("UPDATE community_features SET enabled = 0 WHERE feature_id = 'quotes'").run();
    const request = makeRequest('action=quote', { path: `/${SECRET}/run`, user: userHeader('everyone') });
    const response = await createBot(defaultActions).fetch(request, env);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(FEATURE_OFF_MESSAGE);
});

test('a real command with invalid input replies with its usage line', async () => {
    silenceConsole();
    const env = await makeEnv();
    const request = makeRequest('action=delquote&id=abc', { path: `/${SECRET}/run`, user: userHeader('moderator') });
    const response = await createBot(defaultActions).fetch(request, env);
    expect(await response.text()).toBe('Usage: !delquote <number>');
});

describe('with the real registry, an everyone caller', () => {
    async function askAsEveryone(env, query) {
        const request = makeRequest(query, { path: `/${SECRET}/run`, user: userHeader('everyone') });
        return (await createBot(defaultActions).fetch(request, env)).text();
    }

    test('cannot add a quote', async () => {
        silenceConsole();
        const env = await makeEnv();
        expect(await askAsEveryone(env, 'action=addquote&text=hello')).toBe('Only moderators can use that command.');
        expect((await env.DB.prepare('SELECT COUNT(*) AS total FROM quotes').first()).total).toBe(0);
    });

    test('cannot delete a quote', async () => {
        silenceConsole();
        const env = await makeEnv();
        await env.DB.prepare("INSERT INTO quotes (community_id, num, text) VALUES ('main', 1, 'keep')").run();
        expect(await askAsEveryone(env, 'action=delquote&id=1')).toBe('Only moderators can use that command.');
        expect((await env.DB.prepare('SELECT COUNT(*) AS total FROM quotes').first()).total).toBe(1);
    });
});
