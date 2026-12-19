import { expect, test, vi } from 'vitest';
import * as oauth from 'oauth4webapi';
import {
    displayNameFromUser,
    discordBotHeaders,
    discordUserUrl,
    twitchUserByLoginUrl,
    twitchUsersUrl,
    enabledProviders,
    fetchProfile,
    fetchTwitchUsers,
    getProvider,
    tokenRequestOptions,
} from '../../../src/portal/auth/providers.js';
import { http } from 'msw';
import { network } from '../../network.js';
import { TOKEN_URLS, mockProviders, twitchUsersHandler } from '../../helpers/provider-api.js';

const ENV = {
    TWITCH_CLIENT_ID: 'tid',
    TWITCH_CLIENT_SECRET: 'tsecret',
    DISCORD_CLIENT_ID: 'did',
    DISCORD_CLIENT_SECRET: 'dsecret',
};

test('a provider is enabled only when its client ID and secret are both set', () => {
    expect(getProvider(ENV, 'twitch').clientId).toBe('tid');
    expect(getProvider({ ...ENV, TWITCH_CLIENT_SECRET: '' }, 'twitch')).toBe(null);
    expect(getProvider({ ...ENV, TWITCH_CLIENT_ID: undefined }, 'twitch')).toBe(null);
    expect(getProvider({}, 'discord')).toBe(null);
});

test('unknown provider names are not providers', () => {
    for (const name of ['github', '__proto__', 'constructor', 'toString', '']) {
        expect(getProvider(ENV, name), name).toBe(null);
    }
});

test('enabledProviders lists only the enabled providers', () => {
    expect(enabledProviders(ENV).map((p) => p.id)).toEqual(['twitch', 'discord']);
    expect(enabledProviders({ ...ENV, TWITCH_CLIENT_ID: '' }).map((p) => p.id)).toEqual(['discord']);
    expect(enabledProviders({})).toEqual([]);
});

test('fetchProfile reads a Twitch user with the right headers', async () => {
    const { calls } = mockProviders();
    const profile = await fetchProfile(getProvider(ENV, 'twitch'), 'the-token');
    expect(profile).toEqual({ id: '11785491', displayName: 'Night' });
    expect(calls[0].headers.get('Authorization')).toBe('Bearer the-token');
    expect(calls[0].headers.get('Client-Id')).toBe('tid');
});

test('fetchProfile reads a Discord user with the right header', async () => {
    const { calls } = mockProviders();
    expect(await fetchProfile(getProvider(ENV, 'discord'), 'tok')).toEqual({ id: '555', displayName: 'Night Global' });
    expect(calls[0].headers.get('Authorization')).toBe('Bearer tok');
});

test('fetchProfile rejects failed and unusable answers', async () => {
    const twitch = getProvider(ENV, 'twitch');
    const bad = [
        [{ status: 500, json: {} }, /status 500/],
        [{ status: 401, json: { message: 'no' } }, /status 401/],
        [{ json: { data: [] } }, /valid user ID/],
        [{ json: {} }, /valid user ID/],
        [{ json: { data: [{ id: 'abc', display_name: 'x' }] } }, /valid user ID/],
        [{ json: { data: [{ id: 12, display_name: 'x' }] } }, /valid user ID/],
        [{ json: { data: [{ id: '1,2', display_name: 'x' }] } }, /valid user ID/],
        [{ json: { data: [{ id: '1', display_name: '', login: '' }] } }, /display name/],
    ];
    for (const [profile, message] of bad) {
        mockProviders({ twitch: { profile } });
        await expect(fetchProfile(twitch, 'x')).rejects.toThrow(message);
    }
});

test('fetchTwitchUsers sends the headers and returns the data list', async () => {
    const twitch = getProvider(ENV, 'twitch');
    const calls = [];
    network.use(twitchUsersHandler({ json: { data: [{ id: '1' }] } }, calls));
    expect(await fetchTwitchUsers(twitch, 'tok', twitchUsersUrl(['1']))).toEqual([{ id: '1' }]);
    expect(calls[0].headers.get('authorization')).toBe('Bearer tok');
    expect(calls[0].headers.get('client-id')).toBe('tid');
    expect(new URL(calls[0].url).searchParams.getAll('id')).toEqual(['1']);
});

test('fetchTwitchUsers rejects a failed answer and an answer without a data list', async () => {
    const twitch = getProvider(ENV, 'twitch');
    for (const [options, message] of [
        [{ status: 500, json: {} }, /status 500/],
        [{ json: {} }, /no data list/],
        [{ json: { data: 'no' } }, /no data list/],
    ]) {
        network.use(twitchUsersHandler(options));
        await expect(fetchTwitchUsers(twitch, 'tok', twitchUsersUrl(['1']))).rejects.toThrow(message);
    }
});

test('the Twitch token wrapper joins a scope array and drops the stale length and encoding headers', async () => {
    const body = JSON.stringify({ access_token: 'a', token_type: 'bearer', scope: ['user:read:email', 'openid'] });
    network.use(http.post(TOKEN_URLS.twitch, () => new Response(body, {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'Content-Length': String(body.length), 'X-Keep': 'yes' },
    })));
    const wrapper = tokenRequestOptions(getProvider(ENV, 'twitch'))[oauth.customFetch];
    const response = await wrapper(TOKEN_URLS.twitch, { method: 'POST' });
    expect(response.headers.get('content-length')).toBe(null);
    expect(response.headers.get('content-encoding')).toBe(null);
    expect(response.headers.get('x-keep')).toBe('yes');
    expect((await response.json()).scope).toBe('user:read:email openid');
});

test('the Twitch token wrapper leaves other responses alone', async () => {
    const body = JSON.stringify({ access_token: 'a', scope: 'x' });
    network.use(http.post(TOKEN_URLS.twitch, () => new Response(body, { headers: { 'X-Keep': 'yes' } })));
    const wrapper = tokenRequestOptions(getProvider(ENV, 'twitch'))[oauth.customFetch];
    const response = await wrapper(TOKEN_URLS.twitch, { method: 'POST' });
    expect(response.headers.get('x-keep')).toBe('yes');
    expect(await response.text()).toBe(body);
});

test('the Twitch token wrapper leaves failed responses alone', async () => {
    network.use(http.post(TOKEN_URLS.twitch, () => new Response('{"scope":["a"]}', { status: 400 })));
    const wrapper = tokenRequestOptions(getProvider(ENV, 'twitch'))[oauth.customFetch];
    const response = await wrapper(TOKEN_URLS.twitch, { method: 'POST' });
    expect(response.status).toBe(400);
    expect(await response.text()).toBe('{"scope":["a"]}');
});

test('displayNameFromUser reads the name of each provider, cleaned', () => {
    expect(displayNameFromUser('twitch', { display_name: '  Night  ', login: 'night' })).toBe('Night');
    expect(displayNameFromUser('twitch', { display_name: '', login: 'night' })).toBe('night');
    expect(displayNameFromUser('discord', { global_name: 'Night Global', username: 'night' })).toBe('Night Global');
    expect(displayNameFromUser('discord', { global_name: null, username: 'night' })).toBe('night');
    expect(displayNameFromUser('twitch', { display_name: 'x'.repeat(150) }).length).toBe(100);
    for (const user of [undefined, null, {}, { display_name: 5 }, { display_name: '   ' }]) {
        expect(displayNameFromUser('twitch', user), JSON.stringify(user)).toBe('');
    }
});

test('discordUserUrl builds the URL for an ID of digits only', () => {
    expect(discordUserUrl('123')).toBe('https://discord.com/api/v10/users/123');
});

test.each([[''], ['abc'], ['1/2'], ['1?x=2'], ['../me'], ['1'.repeat(33)], [undefined], [5]])('discordUserUrl refuses the ID %j', (id) => {
    expect(() => discordUserUrl(id)).toThrow('A provider user ID must be digits only.');
});

test('discordBotHeaders sends the token as a bot token', () => {
    expect(discordBotHeaders('abc')).toEqual({ Authorization: 'Bot abc' });
});

test('twitchUsersUrl repeats the id parameter for each ID', () => {
    const url = twitchUsersUrl(['1', '22']);
    expect(url.origin + url.pathname).toBe('https://api.twitch.tv/helix/users');
    expect(url.searchParams.getAll('id')).toEqual(['1', '22']);
});

test.each([[['1', 'abc']], [['1&x=2']], [[5]]])('twitchUsersUrl refuses the IDs %j', (ids) => {
    expect(() => twitchUsersUrl(ids)).toThrow('A provider user ID must be digits only.');
});

test('twitchUserByLoginUrl sets the login parameter', () => {
    const url = twitchUserByLoginUrl('Some_Name1');
    expect(url.origin + url.pathname).toBe('https://api.twitch.tv/helix/users');
    expect(url.searchParams.getAll('login')).toEqual(['Some_Name1']);
});

test.each([[''], ['a'.repeat(26)], ['a&login=b'], ['a b'], [5], [null]])('twitchUserByLoginUrl refuses the login %j', (login) => {
    expect(() => twitchUserByLoginUrl(login)).toThrow('A Twitch login must be');
});
