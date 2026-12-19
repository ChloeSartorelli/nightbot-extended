import { describe, expect, test, vi } from 'vitest';
import { env as workerEnv } from 'cloudflare:workers';
import { network } from '../../network.js';
import { createCommunity } from '../../helpers/communities.js';
import { clearClipAccount } from '../../helpers/clip.js';
import { makePortalEnv } from '../../helpers/portal.js';
import { http, HttpResponse } from 'msw';
import { TOKEN_URLS, twitchRevokeHandler, twitchTokenHandler } from '../../helpers/provider-api.js';
import {
    DEFAULT_DURATION,
    channelChangeStatements,
    deleteOldClips,
    decryptTokens,
    encryptTokens,
    getClipAccessToken,
    getClipProvider,
    getClipSettings,
    listClipAccountsToCheck,
    listRecentClips,
    recordClip,
    removeClipAccount,
    revokeClipTokens,
    saveClipAccount,
    saveClipChecks,
    saveClipSettings,
    setClipProblem,
} from '../../../src/features/clip/store.js';
import { clearTwitchChannel, setTwitchChannel } from '../../../src/portal/store/communities.js';

const HOUR_MS = 60 * 60 * 1000;
const NOW = Date.UTC(2030, 0, 2, 3, 47, 0);

function account(overrides = {}) {
    return {
        twitchUserId: '99',
        displayName: 'Clipper',
        accessToken: 'the-access-token',
        refreshToken: 'the-refresh-token',
        expiresAt: Date.now() + HOUR_MS,
        ...overrides,
    };
}

function row(communityId) {
    return workerEnv.DB.prepare('SELECT * FROM clip_settings WHERE community_id = ?').bind(communityId).first();
}

// Saves an account with this stored text in place of the encrypted tokens.
function insertAccount(db, communityId, ciphertext) {
    return db
        .prepare("INSERT INTO clip_settings (community_id, twitch_user_id, twitch_display_name, token_ciphertext, checked_at) VALUES (?, '1', 'N', ?, datetime('now'))")
        .bind(communityId, ciphertext)
        .run();
}

// The ciphertext of the account, for the guard of setClipProblem().
async function ciphertextOf(communityId) {
    return (await row(communityId)).token_ciphertext;
}

describe('getClipProvider', () => {
    test('returns the Twitch provider when Twitch and the key are set', () => {
        expect(getClipProvider(makePortalEnv()).id).toBe('twitch');
    });

    test.each([['TOKEN_ENCRYPTION_KEY'], ['TWITCH_CLIENT_ID'], ['TWITCH_CLIENT_SECRET']])('returns null without %s', (name) => {
        expect(getClipProvider(makePortalEnv({ [name]: undefined }))).toBeNull();
    });
});

describe('getClipSettings', () => {
    test('has defaults when there is no row', async () => {
        await createCommunity(workerEnv.DB, 'main');
        expect(await getClipSettings(workerEnv.DB, 'main')).toEqual({ duration: DEFAULT_DURATION, viewerTitles: true, account: null, problem: null });
    });

    test('shows the account and the problem, never the tokens', async () => {
        const env = makePortalEnv();
        await createCommunity(env.DB, 'main');
        await saveClipAccount(env, 'main', account());
        await setClipProblem(env.DB, 'main', 'forbidden', await ciphertextOf('main'));
        const settings = await getClipSettings(env.DB, 'main');
        expect(settings).toEqual({ duration: 30, viewerTitles: true, account: { twitchUserId: '99', displayName: 'Clipper' }, problem: 'forbidden' });
    });
});

describe('saveClipSettings', () => {
    test.each([['5', 5], ['60', 60], [' 30 ', 30], [45, 45]])('%j is saved as %i', async (value, expected) => {
        await createCommunity(workerEnv.DB, 'main');
        expect(await saveClipSettings(workerEnv.DB, 'main', { duration: value, viewerTitles: true })).toEqual({ duration: expected });
        expect((await getClipSettings(workerEnv.DB, 'main')).duration).toBe(expected);
    });

    test.each([['4'], ['61'], ['0'], [''], ['abc'], ['10.5'], ['-5'], ['1e1'], ['0030x'], [null], [undefined]])('%j is refused', async (value) => {
        await createCommunity(workerEnv.DB, 'main');
        const result = await saveClipSettings(workerEnv.DB, 'main', { duration: value, viewerTitles: false });
        expect(result).toEqual({ error: 'The clip length must be a whole number from 5 to 60 seconds.' });
        expect(await row('main')).toBeNull();
    });

    test('saves both settings, and creates the row when there is none', async () => {
        await createCommunity(workerEnv.DB, 'main');
        await saveClipSettings(workerEnv.DB, 'main', { duration: '10', viewerTitles: false });
        expect(await getClipSettings(workerEnv.DB, 'main')).toMatchObject({ duration: 10, viewerTitles: false });
        await saveClipSettings(workerEnv.DB, 'main', { duration: '20', viewerTitles: true });
        expect(await getClipSettings(workerEnv.DB, 'main')).toMatchObject({ duration: 20, viewerTitles: true });
    });

    test('a refused save writes nothing, and the saved settings stay', async () => {
        await createCommunity(workerEnv.DB, 'main');
        await saveClipSettings(workerEnv.DB, 'main', { duration: '10', viewerTitles: true });
        await saveClipSettings(workerEnv.DB, 'main', { duration: '4', viewerTitles: false });
        expect(await getClipSettings(workerEnv.DB, 'main')).toMatchObject({ duration: 10, viewerTitles: true });
    });

    test('keeps the connected account', async () => {
        const env = makePortalEnv();
        await createCommunity(env.DB, 'main');
        await saveClipAccount(env, 'main', account());
        await saveClipSettings(env.DB, 'main', { duration: '10', viewerTitles: true });
        expect((await getClipSettings(env.DB, 'main')).account.displayName).toBe('Clipper');
    });
});

describe('saveClipAccount', () => {
    test('stores the tokens encrypted, and keeps the duration of the row', async () => {
        const env = makePortalEnv();
        await createCommunity(env.DB, 'main');
        await saveClipSettings(env.DB, 'main', { duration: '12', viewerTitles: true });
        expect(await saveClipAccount(env, 'main', account({ twitchUserId: '100' }))).toBe(true);
        const stored = await row('main');
        expect(stored.token_ciphertext).toMatch(/^v1\./);
        expect(stored.token_ciphertext).not.toContain('the-access-token');
        expect(stored.token_problem).toBeNull();
        expect(stored.duration).toBe(12);
        expect(stored.twitch_user_id).toBe('100');
        expect(stored.checked_at).not.toBeNull();
    });

    test('saves a new account after the old one was removed', async () => {
        const env = makePortalEnv();
        await createCommunity(env.DB, 'main');
        await saveClipAccount(env, 'main', account());
        network.use(twitchRevokeHandler());
        await removeClipAccount(env, 'main');
        expect(await saveClipAccount(env, 'main', account({ twitchUserId: '100', displayName: 'Other' }))).toBe(true);
        expect((await row('main')).twitch_user_id).toBe('100');
    });

    test('returns false and changes nothing when an account is connected already', async () => {
        const env = makePortalEnv();
        await createCommunity(env.DB, 'main');
        await saveClipAccount(env, 'main', account());
        const before = await row('main');
        expect(await saveClipAccount(env, 'main', account({ twitchUserId: '100', displayName: 'Other' }))).toBe(false);
        expect(await row('main')).toEqual(before);
    });

    test('throws without the encryption key', async () => {
        const env = makePortalEnv({ TOKEN_ENCRYPTION_KEY: undefined });
        await createCommunity(env.DB, 'main');
        await expect(saveClipAccount(env, 'main', account())).rejects.toThrow();
    });
});

describe('setClipProblem', () => {
    test('sets and clears the problem of the account that has this ciphertext', async () => {
        const env = makePortalEnv();
        await createCommunity(env.DB, 'main');
        await saveClipAccount(env, 'main', account());
        const ciphertext = await ciphertextOf('main');
        await setClipProblem(env.DB, 'main', 'forbidden', ciphertext);
        expect((await row('main')).token_problem).toBe('forbidden');
        await setClipProblem(env.DB, 'main', null, ciphertext);
        expect((await row('main')).token_problem).toBeNull();
    });

    test('does not change an account that was replaced after the caller read its tokens', async () => {
        const env = makePortalEnv();
        await createCommunity(env.DB, 'main');
        await saveClipAccount(env, 'main', account());
        const oldCiphertext = await ciphertextOf('main');
        await clearClipAccount(env.DB, 'main');
        await saveClipAccount(env, 'main', account({ twitchUserId: '100' }));
        await setClipProblem(env.DB, 'main', 'token', oldCiphertext);
        expect((await row('main')).token_problem).toBeNull();
    });
});

describe('the clip_settings table', () => {
    test.each([
        ["only the user ID", "twitch_user_id = '1'"],
        ['a ciphertext with no name', "twitch_user_id = '1', token_ciphertext = 'x', checked_at = 'now'"],
        ['a problem with no account', "token_problem = 'token'"],
    ])('refuses %s', async (name, set) => {
        await createCommunity(workerEnv.DB, 'main');
        await saveClipSettings(workerEnv.DB, 'main', { duration: '10', viewerTitles: true });
        await expect(workerEnv.DB.prepare(`UPDATE clip_settings SET ${set} WHERE community_id = 'main'`).run()).rejects.toThrow();
    });
});

describe('the clip_settings duration', () => {
    test.each([[5], [60]])('the table accepts %i', async (duration) => {
        await createCommunity(workerEnv.DB, 'main');
        await workerEnv.DB.prepare("INSERT INTO clip_settings (community_id, duration) VALUES ('main', ?)").bind(duration).run();
        expect((await row('main')).duration).toBe(duration);
    });

    test.each([[4], [61]])('the table refuses %i', async (duration) => {
        await createCommunity(workerEnv.DB, 'main');
        await expect(workerEnv.DB.prepare("INSERT INTO clip_settings (community_id, duration) VALUES ('main', ?)").bind(duration).run()).rejects.toThrow();
    });
});

describe('removeClipAccount', () => {
    test('revokes the access token, clears the account, and keeps the duration', async () => {
        const env = makePortalEnv();
        await createCommunity(env.DB, 'main');
        await saveClipSettings(env.DB, 'main', { duration: '12', viewerTitles: true });
        await saveClipAccount(env, 'main', account());
        const calls = [];
        network.use(twitchRevokeHandler({}, calls));
        await removeClipAccount(env, 'main');
        expect(new URLSearchParams(calls[0].body).get('token')).toBe('the-access-token');
        expect(await row('main')).toMatchObject({
            duration: 12,
            twitch_user_id: null,
            twitch_display_name: null,
            token_ciphertext: null,
            token_problem: null,
            checked_at: null,
        });
        expect((await getClipSettings(env.DB, 'main')).account).toBeNull();
    });

    test('deletes the saved clips of the community, and no others', async () => {
        const env = makePortalEnv();
        await createCommunity(env.DB, 'main');
        await createCommunity(env.DB, 'other');
        await saveClipAccount(env, 'main', account());
        await saveClipAccount(env, 'other', account());
        const clip = { editUrl: null, title: null, requestedBy: null };
        await recordClip(env.DB, 'main', { ...clip, clipId: 'mine', ciphertext: await ciphertextOf('main') });
        await recordClip(env.DB, 'other', { ...clip, clipId: 'theirs', ciphertext: await ciphertextOf('other') });
        network.use(twitchRevokeHandler());
        await removeClipAccount(env, 'main');
        const { results } = await env.DB.prepare('SELECT community_id FROM clips').all();
        expect(results.map((r) => r.community_id)).toEqual(['other']);
    });

    test('still clears the account when the revoke fails', async () => {
        const env = makePortalEnv();
        await createCommunity(env.DB, 'main');
        await saveClipAccount(env, 'main', account());
        vi.spyOn(console, 'error').mockImplementation(() => {});
        network.use(twitchRevokeHandler({ status: 500 }));
        await removeClipAccount(env, 'main');
        expect((await row('main')).token_ciphertext).toBeNull();
    });

    test('still clears the account when the ciphertext cannot be decrypted', async () => {
        const env = makePortalEnv();
        await createCommunity(env.DB, 'main');
        await insertAccount(env.DB, 'main', 'garbage');
        vi.spyOn(console, 'error').mockImplementation(() => {});
        await removeClipAccount(env, 'main');
        expect((await row('main')).token_ciphertext).toBeNull();
    });

    test('does nothing for a community with no account', async () => {
        const env = makePortalEnv();
        await createCommunity(env.DB, 'main');
        await removeClipAccount(env, 'main');
        expect(await row('main')).toBeNull();
    });
});

describe('revokeClipTokens', () => {
    test('revokes the tokens and leaves the account in place', async () => {
        const env = makePortalEnv();
        await createCommunity(env.DB, 'main');
        await saveClipAccount(env, 'main', account());
        const calls = [];
        network.use(twitchRevokeHandler({}, calls));
        await revokeClipTokens(env, 'main');
        expect(calls.map((call) => new URLSearchParams(call.body).get('token'))).toEqual(['the-access-token', 'the-refresh-token']);
        expect((await row('main')).token_ciphertext).not.toBeNull();
    });

    test('an invalid access token is replaced by a refresh, and the new access token and both refresh tokens are revoked', async () => {
        const env = makePortalEnv();
        await createCommunity(env.DB, 'main');
        await saveClipAccount(env, 'main', account());
        const calls = [];
        network.use(twitchRevokeHandler({ statuses: [400, 200, 200, 200] }, calls), twitchTokenHandler());
        await revokeClipTokens(env, 'main');
        expect(calls.map((call) => new URLSearchParams(call.body).get('token'))).toEqual(['the-access-token', 'twitch-access-token', 'the-refresh-token', 'r']);
    });

    test('does nothing without an account, a key, or a Twitch app', async () => {
        const env = makePortalEnv();
        await createCommunity(env.DB, 'main');
        const calls = [];
        network.use(twitchRevokeHandler({}, calls));
        await revokeClipTokens(env, 'main');
        await saveClipAccount(env, 'main', account());
        await revokeClipTokens({ ...env, TOKEN_ENCRYPTION_KEY: undefined }, 'main');
        await revokeClipTokens({ ...env, TWITCH_CLIENT_ID: undefined }, 'main');
        expect(calls.length).toBe(0);
    });
});

describe('decryptTokens', () => {
    const TOKENS = { accessToken: 'a', refreshToken: 'r', expiresAt: NOW };

    test('returns stored tokens that are usable', async () => {
        const env = makePortalEnv();
        expect(await decryptTokens(env, 'main', await encryptTokens(env, 'main', TOKENS))).toEqual(TOKENS);
    });

    test.each([
        ['an empty access token', { accessToken: '' }],
        ['an access token that is not text', { accessToken: 42 }],
        ['an empty refresh token', { refreshToken: '' }],
        ['a refresh token that is not text', { refreshToken: 42 }],
        ['an expiry that is not a number', { expiresAt: 'soon' }],
    ])('refuses stored tokens with %s', async (name, change) => {
        const env = makePortalEnv();
        const ciphertext = await encryptTokens(env, 'main', { ...TOKENS, ...change });
        await expect(decryptTokens(env, 'main', ciphertext)).rejects.toThrow('The stored tokens are not usable.');
    });
});

describe('getClipAccessToken', () => {
    async function connected(overrides) {
        const env = makePortalEnv();
        await createCommunity(env.DB, 'main');
        await saveClipAccount(env, 'main', account(overrides));
        return env;
    }

    test('returns the stored token without a request when it is not near expiry', async () => {
        const env = await connected();
        expect(await getClipAccessToken(env, 'main')).toEqual({ accessToken: 'the-access-token', ciphertext: await ciphertextOf('main') });
    });

    test.each([
        ['no row', async () => { const env = makePortalEnv(); await createCommunity(env.DB, 'main'); return env; }],
        ['no account', async () => { const env = makePortalEnv(); await createCommunity(env.DB, 'main'); await saveClipSettings(env.DB, 'main', { duration: '10', viewerTitles: true }); return env; }],
    ])('%s gives unavailable noAccount', async (name, make) => {
        expect(await getClipAccessToken(await make(), 'main')).toEqual({ unavailable: 'noAccount' });
    });

    test.each([
        ['no encryption key', { TOKEN_ENCRYPTION_KEY: undefined }],
        ['no Twitch app', { TWITCH_CLIENT_ID: undefined }],
    ])('%s gives unavailable setup, and does not mark the account', async (name, missing) => {
        const env = await connected();
        expect(await getClipAccessToken({ ...env, ...missing }, 'main')).toEqual({ unavailable: 'setup' });
        expect((await row('main')).token_problem).toBeNull();
    });

    test('refreshes a token that expires within 5 minutes, and saves the new tokens', async () => {
        const env = await connected({ expiresAt: Date.now() + 4 * 60 * 1000 });
        const calls = [];
        network.use(twitchTokenHandler({ json: { access_token: 'fresh-a', refresh_token: 'fresh-r', token_type: 'bearer', expires_in: 3600, scope: [] } }, calls));
        const refreshed = await getClipAccessToken(env, 'main');
        expect(refreshed.accessToken).toBe('fresh-a');
        expect(refreshed.ciphertext).toBe(await ciphertextOf('main'));
        expect(new URLSearchParams(calls[0].body).get('refresh_token')).toBe('the-refresh-token');
        // The next call uses the saved token.
        expect((await getClipAccessToken(env, 'main')).accessToken).toBe('fresh-a');
        expect(calls.length).toBe(1);
    });

    test('forceRefresh refreshes a token that has not expired', async () => {
        const env = await connected();
        const calls = [];
        network.use(twitchTokenHandler({}, calls));
        expect((await getClipAccessToken(env, 'main', { forceRefresh: true })).accessToken).toBe('twitch-access-token');
        expect(calls.length).toBe(1);
    });

    test('throws if a skipped save finds the old tokens still stored', async () => {
        // A real database cannot do this. The fake save reports 0 changes, so the old tokens stay stored.
        const env = await connected({ expiresAt: Date.now() - 1000 });
        network.use(twitchTokenHandler());
        const db = {
            prepare: (sql) => (sql.startsWith('UPDATE clip_settings SET token_ciphertext')
                ? { bind: () => ({ run: async () => ({ meta: { changes: 0 } }) }) }
                : env.DB.prepare(sql)),
        };
        await expect(getClipAccessToken({ ...env, DB: db }, 'main')).rejects.toThrow('The clip tokens did not change after a skipped save.');
    });

    const FRESH_TOKENS = { access_token: 'fresh-a', refresh_token: 'fresh-r', token_type: 'bearer', expires_in: 3600, scope: [] };

    test('does not save the refreshed tokens over an account that was connected during the refresh, and uses the stored tokens', async () => {
        const env = await connected({ expiresAt: Date.now() - 1000 });
        network.use(http.post(TOKEN_URLS.twitch, async () => {
            await clearClipAccount(env.DB, 'main');
            await saveClipAccount(env, 'main', account({ twitchUserId: '77', accessToken: 'other-a', refreshToken: 'other-r' }));
            return HttpResponse.json(FRESH_TOKENS);
        }));
        const result = await getClipAccessToken(env, 'main');
        expect(result).toEqual({ accessToken: 'other-a', ciphertext: await ciphertextOf('main') });
        expect((await getClipAccessToken(env, 'main')).accessToken).toBe('other-a');
    });

    test('says there is no account when the account was removed during a refresh that worked', async () => {
        const env = await connected({ expiresAt: Date.now() - 1000 });
        network.use(http.post(TOKEN_URLS.twitch, async () => {
            await clearClipAccount(env.DB, 'main');
            return HttpResponse.json(FRESH_TOKENS);
        }));
        expect(await getClipAccessToken(env, 'main')).toEqual({ unavailable: 'noAccount' });
    });

    test('uses the stored tokens, and sets no problem, when the refresh token was refused because another request refreshed first', async () => {
        const env = await connected({ expiresAt: Date.now() - 1000 });
        network.use(http.post(TOKEN_URLS.twitch, async () => {
            // The other request saves new tokens, so the refresh token that this request used is old.
            await env.DB
                .prepare('UPDATE clip_settings SET token_ciphertext = ? WHERE community_id = ?')
                .bind(await encryptTokens(env, 'main', { accessToken: 'newer-a', refreshToken: 'newer-r', expiresAt: Date.now() + HOUR_MS }), 'main')
                .run();
            return HttpResponse.json({ status: 400, message: 'Invalid refresh token' }, { status: 400 });
        }));
        const result = await getClipAccessToken(env, 'main');
        expect(result).toEqual({ accessToken: 'newer-a', ciphertext: await ciphertextOf('main') });
        expect((await row('main')).token_problem).toBeNull();
    });

    test('says there is no account when the account was removed during a refresh that was refused', async () => {
        const env = await connected({ expiresAt: Date.now() - 1000 });
        network.use(http.post(TOKEN_URLS.twitch, async () => {
            await clearClipAccount(env.DB, 'main');
            return HttpResponse.json({ status: 400, message: 'Invalid refresh token' }, { status: 400 });
        }));
        expect(await getClipAccessToken(env, 'main')).toEqual({ unavailable: 'noAccount' });
    });

    test('a rejected refresh sets the token problem', async () => {
        const env = await connected({ expiresAt: Date.now() - 1000 });
        network.use(twitchTokenHandler({ status: 400, json: { status: 400, message: 'Invalid refresh token' } }));
        expect(await getClipAccessToken(env, 'main')).toEqual({ unavailable: 'reconnect' });
        expect((await row('main')).token_problem).toBe('token');
    });

    test('a token problem returns at once, with no request', async () => {
        const env = await connected({ expiresAt: Date.now() - 1000 });
        await setClipProblem(env.DB, 'main', 'token', await ciphertextOf('main'));
        expect(await getClipAccessToken(env, 'main')).toEqual({ unavailable: 'reconnect' });
    });

    test('a refresh that works clears a token mark that was set while it ran, and keeps a forbidden mark', async () => {
        const env = await connected({ expiresAt: Date.now() - 1000 });
        const marked = await ciphertextOf('main');
        network.use(http.post(TOKEN_URLS.twitch, async () => {
            await setClipProblem(env.DB, 'main', 'token', marked);
            return HttpResponse.json({ access_token: 'fresh-a', refresh_token: 'fresh-r', token_type: 'bearer', expires_in: 3600, scope: [] });
        }));
        expect((await getClipAccessToken(env, 'main')).accessToken).toBe('fresh-a');
        expect((await row('main')).token_problem).toBeNull();

        await setClipProblem(env.DB, 'main', 'forbidden', await ciphertextOf('main'));
        const calls = [];
        network.use(twitchTokenHandler({}, calls));
        await getClipAccessToken(env, 'main', { forceRefresh: true });
        expect(calls.length).toBe(1);
        expect((await row('main')).token_problem).toBe('forbidden');
    });

    test('a token that cannot be decrypted is a setup problem, is logged without the text, and does not mark the account', async () => {
        const env = await connected();
        const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
        await env.DB.prepare("UPDATE clip_settings SET token_ciphertext = 'garbage'").run();
        expect(await getClipAccessToken(env, 'main')).toEqual({ unavailable: 'setup' });
        expect((await row('main')).token_problem).toBeNull();
        expect(errors).toHaveBeenCalled();
        expect(JSON.stringify(errors.mock.calls)).not.toContain('garbage');
    });

    test('a wrong encryption key is a setup problem too, and does not mark the account', async () => {
        const env = await connected();
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const otherKey = 'BAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=';
        expect(await getClipAccessToken({ ...env, TOKEN_ENCRYPTION_KEY: otherKey }, 'main')).toEqual({ unavailable: 'setup' });
        expect((await row('main')).token_problem).toBeNull();
    });

    test('a ciphertext cannot be used by another community', async () => {
        const env = await connected();
        await createCommunity(env.DB, 'b');
        await insertAccount(env.DB, 'b', await ciphertextOf('main'));
        vi.spyOn(console, 'error').mockImplementation(() => {});
        expect(await getClipAccessToken(env, 'b')).toEqual({ unavailable: 'setup' });
    });

    test('a forbidden problem does not stop the token being used', async () => {
        const env = await connected();
        await setClipProblem(env.DB, 'main', 'forbidden', await ciphertextOf('main'));
        expect((await getClipAccessToken(env, 'main')).accessToken).toBe('the-access-token');
    });

    test('a network error throws and leaves the account alone', async () => {
        const env = await connected({ expiresAt: Date.now() - 1000 });
        network.use(twitchTokenHandler({ status: 500, json: {} }));
        await expect(getClipAccessToken(env, 'main')).rejects.toThrow();
        expect((await row('main')).token_problem).toBeNull();
    });
});

describe('clips', () => {
    test('listRecentClips returns only clips under 24 hours old, newest first, for the community', async () => {
        await createCommunity(workerEnv.DB, 'main');
        await createCommunity(workerEnv.DB, 'other');
        const insert = (community, id, createdAt) => workerEnv.DB
            .prepare('INSERT INTO clips (community_id, clip_id, edit_url, title, requested_by, created_at) VALUES (?, ?, ?, ?, ?, ?)')
            .bind(community, id, `https://clips.twitch.tv/${id}/edit`, `t ${id}`, 'Night', createdAt).run();
        await insert('main', 'old', '2030-01-01 03:00:00');
        await insert('main', 'older', '2029-12-31 00:00:00');
        await insert('main', 'mid', '2030-01-01 12:00:00');
        await insert('main', 'new', '2030-01-02 03:00:00');
        await insert('other', 'theirs', '2030-01-02 03:00:00');
        const list = await listRecentClips(workerEnv.DB, 'main', NOW);
        expect(list.map((clip) => clip.clipId)).toEqual(['new', 'mid']);
        expect(list[0]).toEqual({
            clipId: 'new',
            editUrl: 'https://clips.twitch.tv/new/edit',
            title: 't new',
            requestedBy: 'Night',
            createdAt: '2030-01-02 03:00:00',
        });
    });

    test('listRecentClips leaves out a clip exactly 24 hours old, and lists one a second newer', async () => {
        await createCommunity(workerEnv.DB, 'main');
        for (const [id, createdAt] of [['edge', '2030-01-01 03:47:00'], ['newer', '2030-01-01 03:47:01']]) {
            await workerEnv.DB.prepare('INSERT INTO clips (community_id, clip_id, created_at) VALUES (?, ?, ?)').bind('main', id, createdAt).run();
        }
        const list = await listRecentClips(workerEnv.DB, 'main', NOW);
        expect(list.map((clip) => clip.clipId)).toEqual(['newer']);
    });

    test('recordClip stores the clip, and a repeat is ignored', async () => {
        const env = makePortalEnv();
        await createCommunity(env.DB, 'main');
        await saveClipAccount(env, 'main', account());
        const clip = { clipId: 'abc', editUrl: null, title: null, requestedBy: null, ciphertext: await ciphertextOf('main') };
        await recordClip(env.DB, 'main', clip);
        await recordClip(env.DB, 'main', clip);
        expect((await listRecentClips(env.DB, 'main', Date.now())).length).toBe(1);
    });

    test('recordClip saves nothing when the account that made the clip was removed or replaced', async () => {
        const env = makePortalEnv();
        await createCommunity(env.DB, 'main');
        await saveClipAccount(env, 'main', account());
        const oldCiphertext = await ciphertextOf('main');
        const clip = { editUrl: null, title: null, requestedBy: null, ciphertext: oldCiphertext };
        await clearClipAccount(env.DB, 'main');
        await recordClip(env.DB, 'main', { ...clip, clipId: 'removed' });
        await saveClipAccount(env, 'main', account({ twitchUserId: '100' }));
        await recordClip(env.DB, 'main', { ...clip, clipId: 'replaced' });
        expect((await listRecentClips(env.DB, 'main', Date.now())).length).toBe(0);
    });

    describe('channelChangeStatements', () => {
        // Two communities with an account and a clip each. `main` has the channel 10.
        async function channelSetup(problem) {
            const env = makePortalEnv();
            for (const id of ['main', 'other']) {
                await createCommunity(env.DB, id);
                await saveClipAccount(env, id, account());
                await env.DB.prepare('INSERT INTO clips (community_id, clip_id) VALUES (?, ?)').bind(id, `clip-${id}`).run();
                await setClipProblem(env.DB, id, problem, await ciphertextOf(id));
            }
            await env.DB.prepare("UPDATE communities SET twitch_channel_id = '10', twitch_channel_name = 'Chan' WHERE id = 'main'").run();
            return env;
        }

        const clipIds = async (env) => (await env.DB.prepare('SELECT clip_id FROM clips').all()).results.map((r) => r.clip_id);

        test('deletes the clips and clears a forbidden mark of the community, and keeps the account and other communities', async () => {
            const env = await channelSetup('forbidden');
            await env.DB.batch(channelChangeStatements(env.DB, 'main', '10'));
            expect(await clipIds(env)).toEqual(['clip-other']);
            const settings = await getClipSettings(env.DB, 'main');
            expect(settings.problem).toBe(null);
            expect(settings.account.displayName).toBe('Clipper');
            expect((await getClipSettings(env.DB, 'other')).problem).toBe('forbidden');
        });

        test('keeps a token mark', async () => {
            const env = await channelSetup('token');
            await env.DB.batch(channelChangeStatements(env.DB, 'main', '10'));
            expect(await clipIds(env)).toEqual(['clip-other']);
            expect((await getClipSettings(env.DB, 'main')).problem).toBe('token');
        });

        test('works for a removed channel (null)', async () => {
            const env = await channelSetup('forbidden');
            await env.DB.prepare("UPDATE communities SET twitch_channel_id = NULL, twitch_channel_name = NULL WHERE id = 'main'").run();
            await env.DB.batch(channelChangeStatements(env.DB, 'main', null));
            expect(await clipIds(env)).toEqual(['clip-other']);
            expect((await getClipSettings(env.DB, 'main')).problem).toBe(null);
        });

        test('changes nothing when the community does not have that channel', async () => {
            const env = await channelSetup('forbidden');
            await env.DB.batch(channelChangeStatements(env.DB, 'main', '11'));
            await env.DB.batch(channelChangeStatements(env.DB, 'main', null));
            expect((await clipIds(env)).sort()).toEqual(['clip-main', 'clip-other']);
            expect((await getClipSettings(env.DB, 'main')).problem).toBe('forbidden');
        });

        test('run with setTwitchChannel, they run when the channel is set', async () => {
            const env = await channelSetup('forbidden');
            const result = await setTwitchChannel(env.DB, 'main', { id: '11', name: 'New' }, channelChangeStatements(env.DB, 'main', '11'));
            expect(result).toEqual({ status: 'saved' });
            expect(await clipIds(env)).toEqual(['clip-other']);
            expect((await getClipSettings(env.DB, 'main')).problem).toBe(null);
        });

        test('run with setTwitchChannel, they change nothing when another community has the channel', async () => {
            const env = await channelSetup('forbidden');
            await createCommunity(env.DB, 'third');
            await setTwitchChannel(env.DB, 'third', { id: '11', name: 'Taken' });
            const result = await setTwitchChannel(env.DB, 'main', { id: '11', name: 'Taken' }, channelChangeStatements(env.DB, 'main', '11'));
            expect(result.takenBy.id).toBe('third');
            expect((await clipIds(env)).sort()).toEqual(['clip-main', 'clip-other']);
            expect((await getClipSettings(env.DB, 'main')).problem).toBe('forbidden');
        });

        test('run with clearTwitchChannel, they run when the channel is removed', async () => {
            const env = await channelSetup('forbidden');
            await clearTwitchChannel(env.DB, 'main', channelChangeStatements(env.DB, 'main', null));
            expect(await clipIds(env)).toEqual(['clip-other']);
            expect((await getClipSettings(env.DB, 'main')).problem).toBe(null);
        });
    });

    test('deleteOldClips deletes in every community and returns the count', async () => {
        await createCommunity(workerEnv.DB, 'main');
        await createCommunity(workerEnv.DB, 'other');
        for (const [community, id, createdAt] of [['main', 'a', '2030-01-01 03:00:00'], ['other', 'b', '2030-01-01 01:00:00'], ['main', 'c', '2030-01-01 04:00:00']]) {
            await workerEnv.DB.prepare('INSERT INTO clips (community_id, clip_id, created_at) VALUES (?, ?, ?)').bind(community, id, createdAt).run();
        }
        expect(await deleteOldClips(workerEnv.DB, NOW)).toBe(2);
        const { results } = await workerEnv.DB.prepare('SELECT clip_id FROM clips').all();
        expect(results.map((r) => r.clip_id)).toEqual(['c']);
    });

    test('deleteOldClips deletes a clip exactly 24 hours old, and keeps one a second newer', async () => {
        await createCommunity(workerEnv.DB, 'main');
        for (const [id, createdAt] of [['edge', '2030-01-01 03:47:00'], ['newer', '2030-01-01 03:47:01']]) {
            await workerEnv.DB.prepare('INSERT INTO clips (community_id, clip_id, created_at) VALUES (?, ?, ?)').bind('main', id, createdAt).run();
        }
        expect(await deleteOldClips(workerEnv.DB, NOW)).toBe(1);
        const { results } = await workerEnv.DB.prepare('SELECT clip_id FROM clips').all();
        expect(results.map((r) => r.clip_id)).toEqual(['newer']);
    });

    test('deleting a community deletes its clips and settings', async () => {
        const env = makePortalEnv();
        await createCommunity(env.DB, 'main');
        await saveClipAccount(env, 'main', account());
        await recordClip(env.DB, 'main', { clipId: 'abc', editUrl: null, title: null, requestedBy: null, ciphertext: await ciphertextOf('main') });
        await env.DB.prepare("DELETE FROM communities WHERE id = 'main'").run();
        expect(await row('main')).toBeNull();
        expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM clips').first()).n).toBe(0);
    });
});

describe('accounts for the hourly run', () => {
    async function connectedAccounts(ids) {
        const env = makePortalEnv();
        for (const id of ids) {
            await createCommunity(env.DB, id);
            await saveClipAccount(env, id, account());
        }
        return env;
    }

    test('listClipAccountsToCheck takes the oldest check first, then the community ID', async () => {
        const env = await connectedAccounts(['a', 'b', 'c', 'd']);
        await env.DB.prepare("UPDATE clip_settings SET checked_at = '2030-01-01 02:00:00' WHERE community_id IN ('a', 'd')").run();
        await env.DB.prepare("UPDATE clip_settings SET checked_at = '2030-01-01 01:00:00' WHERE community_id IN ('b', 'c')").run();
        const list = await listClipAccountsToCheck(env.DB, 10);
        expect(list.map((item) => item.communityId)).toEqual(['b', 'c', 'a', 'd']);
        expect(list[0].ciphertext).toBe(await ciphertextOf('b'));
    });

    test('listClipAccountsToCheck leaves out accounts that must be connected again', async () => {
        const env = await connectedAccounts(['a', 'b', 'c']);
        await setClipProblem(env.DB, 'b', 'token', await ciphertextOf('b'));
        await setClipProblem(env.DB, 'c', 'forbidden', await ciphertextOf('c'));
        const list = await listClipAccountsToCheck(env.DB, 10);
        expect(list.map((item) => item.communityId)).toEqual(['a', 'c']);
    });

    test('listClipAccountsToCheck returns at most the limit', async () => {
        const env = await connectedAccounts(['a', 'b', 'c']);
        expect((await listClipAccountsToCheck(env.DB, 2)).length).toBe(2);
    });

    test('saveClipChecks saves new tokens, marks broken accounts, and skips an account that changed', async () => {
        const env = makePortalEnv();
        for (const id of ['a', 'b', 'c']) {
            await createCommunity(env.DB, id);
            await saveClipAccount(env, id, account());
        }
        const [a, b, c] = await Promise.all(['a', 'b', 'c'].map((id) => row(id)));
        await saveClipChecks(env.DB, [
            { communityId: 'a', oldCiphertext: a.token_ciphertext, outcome: 'refreshed', ciphertext: 'v1.new.text' },
            { communityId: 'b', oldCiphertext: b.token_ciphertext, outcome: 'broken' },
            { communityId: 'c', oldCiphertext: 'stale', outcome: 'refreshed', ciphertext: 'v1.stale.text' },
        ], NOW);
        expect(await row('a')).toMatchObject({ token_ciphertext: 'v1.new.text', checked_at: '2030-01-02 03:47:00' });
        expect(await row('b')).toMatchObject({ token_ciphertext: b.token_ciphertext, token_problem: 'token', checked_at: '2030-01-02 03:47:00' });
        expect(await row('c')).toMatchObject({ token_ciphertext: c.token_ciphertext, checked_at: c.checked_at });
    });

    test('saveClipChecks records the time of a failed check and changes nothing else', async () => {
        const env = makePortalEnv();
        await createCommunity(env.DB, 'a');
        await saveClipAccount(env, 'a', account());
        const before = await row('a');
        await saveClipChecks(env.DB, [{ communityId: 'a', oldCiphertext: before.token_ciphertext, outcome: 'failed' }], NOW);
        expect(await row('a')).toEqual({ ...before, checked_at: '2030-01-02 03:47:00' });
    });

    test('saveClipChecks keeps the old tokens for a valid check, and clears a token mark', async () => {
        const env = makePortalEnv();
        await createCommunity(env.DB, 'a');
        await saveClipAccount(env, 'a', account());
        const before = await row('a');
        await setClipProblem(env.DB, 'a', 'token', before.token_ciphertext);
        await saveClipChecks(env.DB, [{ communityId: 'a', oldCiphertext: before.token_ciphertext, outcome: 'valid' }], NOW);
        expect(await row('a')).toMatchObject({ token_ciphertext: before.token_ciphertext, token_problem: null, checked_at: '2030-01-02 03:47:00' });
    });

    test('saveClipChecks keeps a forbidden mark for a valid check', async () => {
        const env = makePortalEnv();
        await createCommunity(env.DB, 'a');
        await saveClipAccount(env, 'a', account());
        const before = await row('a');
        await setClipProblem(env.DB, 'a', 'forbidden', before.token_ciphertext);
        await saveClipChecks(env.DB, [{ communityId: 'a', oldCiphertext: before.token_ciphertext, outcome: 'valid' }], NOW);
        expect((await row('a')).token_problem).toBe('forbidden');
    });
});
