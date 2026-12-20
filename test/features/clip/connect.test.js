import { describe, expect, test, vi } from 'vitest';
import { network } from '../../network.js';
import { finishClipConnect, revokeGrantedTokens } from '../../../src/features/clip/connect.js';
import { twitchRevokeHandler, twitchTokenHandler } from '../../helpers/provider-api.js';
import { makePortalEnv } from '../../helpers/portal.js';

describe('revokeGrantedTokens', () => {
    test.each([
        ['no refresh token', undefined],
        ['an empty refresh token', ''],
        ['a refresh token that is not text', 42],
    ])('with %s, revokes only the access token, does not refresh, and logs no error', async (name, refreshToken) => {
        const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
        const revokes = [];
        const refreshes = [];
        // The access token is not valid, so a usable refresh token would be used to refresh.
        network.use(twitchRevokeHandler({ status: 400 }, revokes), twitchTokenHandler({}, refreshes));
        await revokeGrantedTokens(makePortalEnv(), { access_token: 'the-access', refresh_token: refreshToken });
        expect(revokes.map((call) => new URLSearchParams(call.body).get('token'))).toEqual(['the-access']);
        expect(refreshes.length).toBe(0);
        expect(errors).not.toHaveBeenCalled();
    });

    test('passes a usable refresh token on to be revoked', async () => {
        const revokes = [];
        network.use(twitchRevokeHandler({}, revokes));
        await revokeGrantedTokens(makePortalEnv(), { access_token: 'the-access', refresh_token: 'the-refresh' });
        expect(revokes.map((call) => new URLSearchParams(call.body).get('token'))).toEqual(['the-access', 'the-refresh']);
    });

    test.each([
        ['no access token', undefined],
        ['an empty access token', ''],
        ['an access token that is not text', 42],
    ])('with %s, refreshes with the refresh token, then revokes every token', async (name, accessToken) => {
        const revokes = [];
        const refreshes = [];
        network.use(twitchRevokeHandler({}, revokes), twitchTokenHandler({ json: { access_token: 'new-access', refresh_token: 'new-r', token_type: 'bearer', expires_in: 3600, scope: [] } }, refreshes));
        await revokeGrantedTokens(makePortalEnv(), { access_token: accessToken, refresh_token: 'the-refresh' });
        expect(new URLSearchParams(refreshes[0].body).get('refresh_token')).toBe('the-refresh');
        expect(revokes.map((call) => new URLSearchParams(call.body).get('token'))).toEqual(['new-access', 'the-refresh', 'new-r']);
    });

    test('with no Twitch app set up, revokes nothing and logs no error', async () => {
        const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
        const revokes = [];
        network.use(twitchRevokeHandler({}, revokes));
        await revokeGrantedTokens({ ...makePortalEnv(), TWITCH_CLIENT_ID: undefined }, { access_token: 'the-access', refresh_token: 'the-refresh' });
        expect(revokes.length).toBe(0);
        expect(errors).not.toHaveBeenCalled();
    });

    test('with no usable token, revokes nothing', async () => {
        const revokes = [];
        network.use(twitchRevokeHandler({}, revokes));
        await revokeGrantedTokens(makePortalEnv(), { access_token: '', refresh_token: '' });
        expect(revokes.length).toBe(0);
    });
});

describe('finishClipConnect', () => {
    test('revokes the new tokens, and does not hide the error, when something fails unexpectedly', async () => {
        const revokes = [];
        network.use(twitchRevokeHandler({}, revokes));
        const context = { env: makePortalEnv(), get() { throw new Error('boom'); } };
        await expect(finishClipConnect(context, { access_token: 'the-access', refresh_token: 'the-refresh' }, { id: '1', displayName: 'N' }, { userId: 1 }))
            .rejects.toThrow('boom');
        expect(revokes.map((call) => new URLSearchParams(call.body).get('token'))).toEqual(['the-access', 'the-refresh']);
    });
});
