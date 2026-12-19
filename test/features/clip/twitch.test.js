import { describe, expect, test, vi } from 'vitest';
import { network } from '../../network.js';
import { getProvider } from '../../../src/portal/auth/providers.js';
import { http, HttpResponse } from 'msw';
import { createClip, getClips, refreshUserToken, revokeTokens, storedTokensFrom, validateToken } from '../../../src/features/clip/twitch.js';
import {
    REVOKE_URL,
    twitchCreateClipHandler,
    twitchGetClipsHandler,
    twitchRevokeHandler,
    twitchTokenHandler,
    twitchValidateHandler,
} from '../../helpers/provider-api.js';

const provider = getProvider({ TWITCH_CLIENT_ID: 'twitch-client', TWITCH_CLIENT_SECRET: 'twitch-client-secret' }, 'twitch');
const CLIP = { broadcasterId: '123', title: 'A title', duration: 20 };

describe('storedTokensFrom', () => {
    const RESPONSE = { access_token: 'a', refresh_token: 'r', expires_in: 3600 };

    test('returns the tokens and the expiry in ms', () => {
        const before = Date.now();
        const tokens = storedTokensFrom(RESPONSE);
        expect(tokens).toMatchObject({ accessToken: 'a', refreshToken: 'r' });
        expect(tokens.expiresAt).toBeGreaterThanOrEqual(before + 3600 * 1000);
        expect(tokens.expiresAt).toBeLessThanOrEqual(Date.now() + 3600 * 1000);
    });

    test('uses the fallback refresh token when the answer has none', () => {
        expect(storedTokensFrom({ ...RESPONSE, refresh_token: undefined }, 'old').refreshToken).toBe('old');
    });

    test.each([
        ['no access token', { access_token: undefined }],
        ['an empty access token', { access_token: '' }],
        ['no refresh token', { refresh_token: undefined }],
        ['an empty refresh token', { refresh_token: '' }],
        ['no expires_in', { expires_in: undefined }],
        ['a zero expires_in', { expires_in: 0 }],
        ['a negative expires_in', { expires_in: -5 }],
        ['a text expires_in', { expires_in: '3600' }],
        ['an infinite expires_in', { expires_in: Infinity }],
    ])('throws for %s', (name, change) => {
        expect(() => storedTokensFrom({ ...RESPONSE, ...change })).toThrow();
    });
});

describe('refreshUserToken', () => {
    test('returns the new tokens and the expiry in ms', async () => {
        const calls = [];
        network.use(twitchTokenHandler({ json: { access_token: 'new-a', refresh_token: 'new-r', token_type: 'bearer', expires_in: 3600, scope: ['clips:edit'] } }, calls));
        const before = Date.now();
        const result = await refreshUserToken(provider, 'old-r');
        expect(result.accessToken).toBe('new-a');
        expect(result.refreshToken).toBe('new-r');
        expect(result.expiresAt).toBeGreaterThanOrEqual(before + 3600 * 1000);
        expect(result.expiresAt).toBeLessThanOrEqual(Date.now() + 3600 * 1000);
        const body = new URLSearchParams(calls[0].body);
        expect(body.get('grant_type')).toBe('refresh_token');
        expect(body.get('refresh_token')).toBe('old-r');
        expect(body.get('client_id')).toBe('twitch-client');
    });

    test('keeps the old refresh token when Twitch returns none', async () => {
        network.use(twitchTokenHandler({ json: { access_token: 'new-a', token_type: 'bearer', expires_in: 3600, scope: [] } }));
        expect((await refreshUserToken(provider, 'old-r')).refreshToken).toBe('old-r');
    });

    test.each([[400], [401]])('status %i means the refresh token is invalid', async (status) => {
        network.use(twitchTokenHandler({ status, json: { status, message: 'Invalid refresh token' } }));
        expect(await refreshUserToken(provider, 'bad')).toEqual({ invalid: true });
    });

    test('the message is matched without regard to case', async () => {
        network.use(twitchTokenHandler({ status: 400, json: { status: 400, message: 'invalid REFRESH token' } }));
        expect(await refreshUserToken(provider, 'bad')).toEqual({ invalid: true });
    });

    test.each([
        [400, { status: 400, message: 'invalid client secret' }],
        [401, { status: 401, message: 'Unauthorized' }],
        [400, null],
    ])('status %i with another message is a failed attempt and not an invalid token', async (status, json) => {
        network.use(twitchTokenHandler({ status, json }));
        await expect(refreshUserToken(provider, 'r')).rejects.toThrow();
    });

    test('another failure throws', async () => {
        network.use(twitchTokenHandler({ status: 500, json: { message: 'down' } }));
        await expect(refreshUserToken(provider, 'r')).rejects.toThrow();
    });

    test('an answer with no usable expiry throws', async () => {
        network.use(twitchTokenHandler({ json: { access_token: 'new-a', token_type: 'bearer', scope: [] } }));
        await expect(refreshUserToken(provider, 'r')).rejects.toThrow();
    });
});

describe('validateToken', () => {
    test('200 is valid, and the header is OAuth <token>', async () => {
        const calls = [];
        network.use(twitchValidateHandler({}, calls));
        expect(await validateToken('tok')).toEqual({ valid: true });
        expect(calls[0].headers.get('Authorization')).toBe('OAuth tok');
    });

    test('401 is not valid', async () => {
        network.use(twitchValidateHandler({ status: 401, json: { status: 401, message: 'invalid access token' } }));
        expect(await validateToken('tok')).toEqual({ valid: false });
    });

    test('another status throws', async () => {
        network.use(twitchValidateHandler({ status: 500, json: {} }));
        await expect(validateToken('tok')).rejects.toThrow();
    });
});

describe('createClip', () => {
    test('sends the channel, title, and duration, and returns the clip', async () => {
        const calls = [];
        network.use(twitchCreateClipHandler({}, calls));
        const result = await createClip(provider, 'tok', CLIP);
        expect(result).toEqual({
            status: 'created',
            id: 'AwkwardHelplessSalamander',
            editUrl: 'https://clips.twitch.tv/AwkwardHelplessSalamander/edit',
        });
        const url = new URL(calls[0].url);
        expect(calls[0].method).toBe('POST');
        expect(url.searchParams.get('broadcaster_id')).toBe('123');
        expect(url.searchParams.get('title')).toBe('A title');
        expect(url.searchParams.get('duration')).toBe('20');
        expect(calls[0].headers.get('Authorization')).toBe('Bearer tok');
        expect(calls[0].headers.get('Client-Id')).toBe('twitch-client');
    });

    test('leaves out the title when it is null', async () => {
        const calls = [];
        network.use(twitchCreateClipHandler({}, calls));
        await createClip(provider, 'tok', { ...CLIP, title: null });
        expect(new URL(calls[0].url).searchParams.has('title')).toBe(false);
    });

    test.each([[400], [401], [403], [404], [429]])('status %i is returned as a number', async (status) => {
        network.use(twitchCreateClipHandler({ status, json: { message: 'x' } }));
        expect(await createClip(provider, 'tok', CLIP)).toEqual({ status });
    });

    test('another status throws', async () => {
        network.use(twitchCreateClipHandler({ status: 500, json: {} }));
        await expect(createClip(provider, 'tok', CLIP)).rejects.toThrow();
    });

    test.each([[{ data: [] }], [{}], [{ data: [{ id: 'bad id!' }] }], [{ data: [{ id: 'a'.repeat(101) }] }], [{ data: [{ id: 5 }] }]])('an answer that is not usable throws: %j', async (json) => {
        network.use(twitchCreateClipHandler({ json }));
        await expect(createClip(provider, 'tok', CLIP)).rejects.toThrow();
    });

    test.each([
        ['http://clips.twitch.tv/x/edit'],
        ['https://evil.test/x'],
        ['https://twitch.tv.evil.test/x'],
        ['https://eviltwitch.tv/x'],
        ['https://twitch.tv:8443.evil.test/x'],
        ['javascript:alert(1)'],
        ['not a url'],
        [undefined],
    ])('the edit URL %j is dropped', async (editUrl) => {
        network.use(twitchCreateClipHandler({ json: { data: [{ id: 'abc', edit_url: editUrl }] } }));
        expect((await createClip(provider, 'tok', CLIP)).editUrl).toBeNull();
    });

    test('an edit URL on twitch.tv itself is kept', async () => {
        network.use(twitchCreateClipHandler({ json: { data: [{ id: 'abc', edit_url: 'https://twitch.tv/x/edit' }] } }));
        expect((await createClip(provider, 'tok', CLIP)).editUrl).toBe('https://twitch.tv/x/edit');
    });
});

describe('getClips', () => {
    const FULL_CLIP = {
        id: 'one',
        url: 'https://clips.twitch.tv/one',
        thumbnail_url: 'https://static-cdn.jtvnw.net/one.jpg',
        title: 'T',
        video_id: '55',
        vod_offset: 3725,
        creator_name: 'Night',
        created_at: '2030-01-01T00:00:00Z',
        duration: 30,
    };

    async function getOne(fields) {
        network.use(twitchGetClipsHandler({ json: { data: [{ ...FULL_CLIP, ...fields }] } }));
        return (await getClips(provider, 'tok', ['one']))[0];
    }

    test('asks for all IDs in one request and returns the safe fields', async () => {
        const calls = [];
        network.use(twitchGetClipsHandler({ json: { data: [FULL_CLIP] } }, calls));
        const clips = await getClips(provider, 'tok', ['one', 'two']);
        expect(calls.length).toBe(1);
        expect(new URL(calls[0].url).searchParams.getAll('id')).toEqual(['one', 'two']);
        expect(clips).toEqual([{
            id: 'one',
            title: 'T',
            watchUrl: 'https://clips.twitch.tv/one',
            thumbnailUrl: 'https://static-cdn.jtvnw.net/one.jpg',
            vodUrl: 'https://www.twitch.tv/videos/55?t=1h2m5s',
        }]);
    });

    test('no IDs means no request', async () => {
        expect(await getClips(provider, 'tok', [])).toEqual([]);
    });

    test('an ID with a bad format is not sent, and a returned clip with a bad ID is skipped', async () => {
        const calls = [];
        network.use(twitchGetClipsHandler({ json: { data: [{ id: 'good' }, { id: 'bad id' }] } }, calls));
        const clips = await getClips(provider, 'tok', ['good', 'bad&id=x']);
        expect(new URL(calls[0].url).searchParams.getAll('id')).toEqual(['good']);
        expect(clips.map((clip) => clip.id)).toEqual(['good']);
    });

    test('asks for the newest 100 IDs only', async () => {
        const calls = [];
        network.use(twitchGetClipsHandler({}, calls));
        await getClips(provider, 'tok', Array.from({ length: 150 }, (unused, index) => `c${index}`));
        expect(new URL(calls[0].url).searchParams.getAll('id').length).toBe(100);
    });

    test.each([
        ['https://clips.twitch.tv/one', 'https://clips.twitch.tv/one'],
        ['https://www.twitch.tv/night/clip/one', 'https://www.twitch.tv/night/clip/one'],
        ['http://clips.twitch.tv/one', null],
        ['https://evil.test/one', null],
        ['https://clips.twitch.tv.evil.test/one', null],
        ['javascript:alert(1)', null],
        [null, null],
    ])('the watch URL %j becomes %j', async (url, expected) => {
        expect((await getOne({ url })).watchUrl).toBe(expected);
    });

    test.each([
        ['https://static-cdn.jtvnw.net/one.jpg', 'https://static-cdn.jtvnw.net/one.jpg'],
        ['https://clips-media-assets2.twitch.tv/one.jpg', 'https://clips-media-assets2.twitch.tv/one.jpg'],
        ['http://static-cdn.jtvnw.net/one.jpg', null],
        ['https://evil.test/one.jpg', null],
        [undefined, null],
    ])('the thumbnail URL %j becomes %j', async (thumbnail, expected) => {
        expect((await getOne({ thumbnail_url: thumbnail })).thumbnailUrl).toBe(expected);
    });

    test.each([
        ['55', 0, 'https://www.twitch.tv/videos/55?t=0h0m0s'],
        ['55', 3600, 'https://www.twitch.tv/videos/55?t=1h0m0s'],
        ['55', -1, null],
        ['55', 1.5, null],
        ['55', null, null],
        ['55', '120', null],
        ['5x', 120, null],
        ['../55', 120, null],
        [null, 120, null],
    ])('the video %j at offset %j becomes %j', async (videoId, offset, expected) => {
        expect((await getOne({ video_id: videoId, vod_offset: offset })).vodUrl).toBe(expected);
    });

    test('a title that is not text becomes null', async () => {
        expect((await getOne({ title: 5 })).title).toBeNull();
    });

    test('a failure throws', async () => {
        network.use(twitchGetClipsHandler({ status: 500, json: {} }));
        await expect(getClips(provider, 'tok', ['one'])).rejects.toThrow();
    });

    test('an answer with no data list throws', async () => {
        network.use(twitchGetClipsHandler({ json: {} }));
        await expect(getClips(provider, 'tok', ['one'])).rejects.toThrow();
    });
});

describe('revokeTokens', () => {
    const TOKENS = { accessToken: 'the-access', refreshToken: 'the-refresh' };

    test('revokes the access token with the client ID, then the refresh token, and does not refresh', async () => {
        const revokes = [];
        const refreshes = [];
        network.use(twitchRevokeHandler({}, revokes), twitchTokenHandler({}, refreshes));
        await revokeTokens(provider, TOKENS);
        const body = new URLSearchParams(revokes[0].body);
        expect(body.get('client_id')).toBe('twitch-client');
        expect(revokes.map((call) => new URLSearchParams(call.body).get('token'))).toEqual(['the-access', 'the-refresh']);
        expect(refreshes.length).toBe(0);
    });

    test('an invalid access token is replaced by a refresh, and the new access token and both refresh tokens are revoked', async () => {
        const revokes = [];
        const refreshes = [];
        network.use(
            twitchRevokeHandler({ statuses: [400, 200, 200, 200] }, revokes),
            twitchTokenHandler({ json: { access_token: 'new-access', refresh_token: 'new-r', token_type: 'bearer', expires_in: 3600, scope: [] } }, refreshes)
        );
        await revokeTokens(provider, TOKENS);
        expect(new URLSearchParams(refreshes[0].body).get('refresh_token')).toBe('the-refresh');
        expect(revokes.map((call) => new URLSearchParams(call.body).get('token'))).toEqual(['the-access', 'new-access', 'the-refresh', 'new-r']);
    });

    test('no refresh token and an invalid access token makes no refresh, and only the access token is revoked', async () => {
        const revokes = [];
        const refreshes = [];
        network.use(twitchRevokeHandler({ status: 400 }, revokes), twitchTokenHandler({}, refreshes));
        await revokeTokens(provider, { accessToken: 'the-access', refreshToken: null });
        expect(refreshes.length).toBe(0);
        expect(revokes.map((call) => new URLSearchParams(call.body).get('token'))).toEqual(['the-access']);
    });

    test('with no access token, refreshes first, then revokes the new access token and both refresh tokens', async () => {
        const revokes = [];
        const refreshes = [];
        network.use(twitchRevokeHandler({}, revokes), twitchTokenHandler({ json: { access_token: 'new-access', refresh_token: 'new-r', token_type: 'bearer', expires_in: 3600, scope: [] } }, refreshes));
        await revokeTokens(provider, { accessToken: null, refreshToken: 'the-refresh' });
        expect(new URLSearchParams(refreshes[0].body).get('refresh_token')).toBe('the-refresh');
        expect(revokes.map((call) => new URLSearchParams(call.body).get('token'))).toEqual(['new-access', 'the-refresh', 'new-r']);
    });

    test('with no access token and an invalid refresh token, revokes nothing', async () => {
        const revokes = [];
        network.use(
            twitchRevokeHandler({}, revokes),
            twitchTokenHandler({ status: 400, json: { status: 400, message: 'Invalid refresh token' } })
        );
        await revokeTokens(provider, { accessToken: null, refreshToken: 'the-refresh' });
        expect(revokes.length).toBe(0);
    });

    test('an invalid refresh token leaves only the access token to revoke', async () => {
        const revokes = [];
        network.use(
            twitchRevokeHandler({ status: 400 }, revokes),
            twitchTokenHandler({ status: 400, json: { status: 400, message: 'Invalid refresh token' } })
        );
        await revokeTokens(provider, TOKENS);
        expect(revokes.map((call) => new URLSearchParams(call.body).get('token'))).toEqual(['the-access']);
    });

    test('a network error does not refresh, does not throw, still tries the refresh token, and the log has no token', async () => {
        const refreshes = [];
        const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
        network.use(http.post(REVOKE_URL, () => HttpResponse.error()), twitchTokenHandler({}, refreshes));
        await expect(revokeTokens(provider, TOKENS)).resolves.toBeUndefined();
        expect(refreshes.length).toBe(0);
        expect(errors).toHaveBeenCalledTimes(2);
        expect(JSON.stringify(errors.mock.calls)).not.toContain('the-access');
        expect(JSON.stringify(errors.mock.calls)).not.toContain('the-refresh');
    });

    test('a failure of the refresh token revoke does not throw', async () => {
        const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
        let calls = 0;
        network.use(http.post(REVOKE_URL, () => {
            calls += 1;
            return calls === 1 ? new HttpResponse(null, { status: 200 }) : HttpResponse.error();
        }));
        await expect(revokeTokens(provider, TOKENS)).resolves.toBeUndefined();
        expect(calls).toBe(2);
        expect(errors).toHaveBeenCalledTimes(1);
    });

    test('another failure does not refresh', async () => {
        const refreshes = [];
        const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
        network.use(twitchRevokeHandler({ status: 500 }), twitchTokenHandler({}, refreshes));
        await expect(revokeTokens(provider, TOKENS)).resolves.toBeUndefined();
        expect(refreshes.length).toBe(0);
        expect(errors).not.toHaveBeenCalled();
    });

    test('a failed refresh does not throw, still revokes the old refresh token, and the log has no token', async () => {
        const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
        const revokes = [];
        network.use(twitchRevokeHandler({ status: 400 }, revokes), twitchTokenHandler({ status: 500, json: {} }));
        await expect(revokeTokens(provider, TOKENS)).resolves.toBeUndefined();
        expect(revokes.map((call) => new URLSearchParams(call.body).get('token'))).toEqual(['the-access', 'the-refresh']);
        const logged = JSON.stringify(errors.mock.calls);
        expect(errors).toHaveBeenCalled();
        expect(logged).not.toContain('the-access');
        expect(logged).not.toContain('the-refresh');
    });
});
