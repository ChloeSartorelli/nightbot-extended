import { describe, expect, test, vi } from 'vitest';
import { env as workerEnv } from 'cloudflare:workers';
import { network } from '../../network.js';
import { createCommunity } from '../../helpers/communities.js';
import { clearClipAccount, clipAccountRow, clipSettingsRow, connectLinkRows, expireConnectLinks, insertClipAccount } from '../../helpers/clip.js';
import { makeUser } from '../../helpers/users.js';
import { sha256Hex } from '../../../src/crypto.js';
import { makePortalEnv } from '../../helpers/portal.js';
import { http, HttpResponse } from 'msw';
import { TOKEN_URLS, twitchRevokeHandler, twitchTokenHandler } from '../../helpers/provider-api.js';
import {
    CONNECT_LINK_LIFETIME_MINUTES,
    CONNECT_LINK_OPEN_MINUTES,
    DEFAULT_DURATION,
    bindClipConnectLink,
    claimClipConnectLink,
    channelChangeStatements,
    clearClipForbidden,
    createClipConnectLink,
    deleteOldClips,
    decryptTokens,
    encryptTokens,
    getClipAccessToken,
    getClipAccount,
    getClipAccountToCheck,
    getClipProvider,
    getClipSettings,
    listRecentClips,
    recordClip,
    removeClipAccount,
    saveClipAccount,
    saveClipCheck,
    saveClipSettings,
    setClipForbidden,
    setClipTokenBroken,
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
    return clipSettingsRow(workerEnv.DB, communityId);
}

// The ciphertext of the account, for the guards of the store functions.
async function ciphertextOf() {
    return (await clipAccountRow(workerEnv.DB)).token_ciphertext;
}

const CLIP = { editUrl: null, title: null, requestedBy: null };

describe('getClipProvider', () => {
    test('returns the Twitch provider when Twitch and the key are set', () => {
        expect(getClipProvider(makePortalEnv()).id).toBe('twitch');
    });

    test.each([['TOKEN_ENCRYPTION_KEY'], ['TWITCH_CLIENT_ID'], ['TWITCH_CLIENT_SECRET']])('returns null without %s', (name) => {
        expect(getClipProvider(makePortalEnv({ [name]: undefined }))).toBeNull();
    });
});

describe('getClipAccount', () => {
    test('is null when no account is connected', async () => {
        expect(await getClipAccount(workerEnv.DB)).toBeNull();
    });

    test('shows the account and whether it is broken, never the tokens', async () => {
        const env = makePortalEnv();
        await saveClipAccount(env, account());
        expect(await getClipAccount(env.DB)).toEqual({ twitchUserId: '99', displayName: 'Clipper', broken: false });
        await setClipTokenBroken(env.DB, await ciphertextOf());
        expect(await getClipAccount(env.DB)).toEqual({ twitchUserId: '99', displayName: 'Clipper', broken: true });
    });
});

describe('getClipSettings', () => {
    test('has defaults when there is no row', async () => {
        await createCommunity(workerEnv.DB, 'main');
        expect(await getClipSettings(workerEnv.DB, 'main')).toEqual({ duration: DEFAULT_DURATION, viewerTitles: true, forbidden: false });
    });

    test('shows the forbidden mark of the community', async () => {
        await createCommunity(workerEnv.DB, 'main');
        await createCommunity(workerEnv.DB, 'other');
        await saveClipAccount(makePortalEnv(), account());
        await setClipForbidden(workerEnv.DB, 'main', '99');
        expect(await getClipSettings(workerEnv.DB, 'main')).toEqual({ duration: 30, viewerTitles: true, forbidden: true });
        expect((await getClipSettings(workerEnv.DB, 'other')).forbidden).toBe(false);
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

    test('keeps the forbidden mark and the connected account', async () => {
        const env = makePortalEnv();
        await createCommunity(env.DB, 'main');
        await saveClipAccount(env, account());
        await setClipForbidden(env.DB, 'main', '99');
        await saveClipSettings(env.DB, 'main', { duration: '10', viewerTitles: true });
        expect((await getClipSettings(env.DB, 'main')).forbidden).toBe(true);
        expect((await getClipAccount(env.DB)).displayName).toBe('Clipper');
    });
});

describe('saveClipAccount', () => {
    test('stores the tokens encrypted', async () => {
        const env = makePortalEnv();
        expect(await saveClipAccount(env, account({ twitchUserId: '100' }))).toBe(true);
        const stored = await clipAccountRow(env.DB);
        expect(stored.id).toBe(1);
        expect(stored.token_ciphertext).toMatch(/^v1\./);
        expect(stored.token_ciphertext).not.toContain('the-access-token');
        expect(stored.token_broken).toBe(0);
        expect(stored.twitch_user_id).toBe('100');
    });

    test('saves a new account after the old one was removed', async () => {
        const env = makePortalEnv();
        await saveClipAccount(env, account());
        network.use(twitchRevokeHandler());
        await removeClipAccount(env);
        expect(await saveClipAccount(env, account({ twitchUserId: '100', displayName: 'Other' }))).toBe(true);
        expect((await clipAccountRow(env.DB)).twitch_user_id).toBe('100');
    });

    test('returns false, changes nothing, and keeps forbidden marks when an account is connected already', async () => {
        const env = makePortalEnv();
        await createCommunity(env.DB, 'main');
        await saveClipAccount(env, account());
        await setClipForbidden(env.DB, 'main', '99');
        const before = await clipAccountRow(env.DB);
        expect(await saveClipAccount(env, account({ twitchUserId: '100', displayName: 'Other' }))).toBe(false);
        expect(await clipAccountRow(env.DB)).toEqual(before);
        expect((await row('main')).forbidden).toBe(1);
    });

    test('throws without the encryption key', async () => {
        const env = makePortalEnv({ TOKEN_ENCRYPTION_KEY: undefined });
        await expect(saveClipAccount(env, account())).rejects.toThrow();
    });

    test('deletes the connect links', async () => {
        const env = makePortalEnv();
        const user = await makeUser(env.DB, 'twitch', '500', 'Olly', { owner: true });
        await createClipConnectLink(env.DB, user.id);
        expect(await saveClipAccount(env, account())).toBe(true);
        expect(await connectLinkRows(env.DB)).toEqual([]);
    });

    test('deletes the connect links when an account is connected already, and returns false', async () => {
        const env = makePortalEnv();
        const user = await makeUser(env.DB, 'twitch', '500', 'Olly', { owner: true });
        await saveClipAccount(env, account());
        await createClipConnectLink(env.DB, user.id);
        expect(await saveClipAccount(env, account({ twitchUserId: '100' }))).toBe(false);
        expect(await connectLinkRows(env.DB)).toEqual([]);
    });
});

describe('connect links', () => {
    async function owner(env, providerUserId = '500') {
        return makeUser(env.DB, 'twitch', providerUserId, 'Olly', { owner: true });
    }

    test('createClipConnectLink returns a token, and stores only its hash, for the user, with a 5 minute expiry', async () => {
        const env = makePortalEnv();
        const user = await owner(env);
        const token = await createClipConnectLink(env.DB, user.id);
        expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
        const rows = await connectLinkRows(env.DB);
        expect(rows).toHaveLength(1);
        expect(rows[0].token_hash).toBe(await sha256Hex(token));
        expect(JSON.stringify(rows)).not.toContain(token);
        expect(rows[0].user_id).toBe(user.id);
        expect(CONNECT_LINK_LIFETIME_MINUTES).toBe(5);
        const minutes = await env.DB
            .prepare("SELECT (julianday(expires_at) - julianday('now')) * 24 * 60 AS minutes FROM clip_connect_links")
            .first('minutes');
        expect(minutes).toBeGreaterThan(4.9);
        expect(minutes).toBeLessThanOrEqual(5);
    });

    test('createClipConnectLink replaces an older link', async () => {
        const env = makePortalEnv();
        const user = await owner(env);
        const first = await createClipConnectLink(env.DB, user.id);
        const second = await createClipConnectLink(env.DB, user.id);
        expect(await connectLinkRows(env.DB)).toHaveLength(1);
        expect(await bindClipConnectLink(env.DB, first, 'state-1')).toBeNull();
        expect(await bindClipConnectLink(env.DB, second, 'state-2')).toBe(user.id);
    });

    test('bindClipConnectLink returns the user ID once, stores only the hash of the state, and extends the expiry', async () => {
        const env = makePortalEnv();
        const user = await owner(env);
        const token = await createClipConnectLink(env.DB, user.id);
        expect(await bindClipConnectLink(env.DB, token, 'the-state')).toBe(user.id);
        const rows = await connectLinkRows(env.DB);
        expect(rows).toHaveLength(1);
        expect(rows[0].state_hash).toBe(await sha256Hex('the-state'));
        expect(JSON.stringify(rows)).not.toContain('the-state');
        expect(CONNECT_LINK_OPEN_MINUTES).toBe(10);
        const minutes = await env.DB
            .prepare("SELECT (julianday(expires_at) - julianday('now')) * 24 * 60 AS minutes FROM clip_connect_links")
            .first('minutes');
        expect(minutes).toBeGreaterThan(9.9);
        expect(minutes).toBeLessThanOrEqual(10);
        expect(await bindClipConnectLink(env.DB, token, 'another-state')).toBeNull();
        expect((await connectLinkRows(env.DB))[0].state_hash).toBe(await sha256Hex('the-state'));
    });

    test('bindClipConnectLink returns null for an unknown token, and changes nothing', async () => {
        const env = makePortalEnv();
        const user = await owner(env);
        await createClipConnectLink(env.DB, user.id);
        expect(await bindClipConnectLink(env.DB, 'x'.repeat(43), 'the-state')).toBeNull();
        expect((await connectLinkRows(env.DB))[0].state_hash).toBeNull();
    });

    test('bindClipConnectLink returns null for an expired link', async () => {
        const env = makePortalEnv();
        const user = await owner(env);
        const token = await createClipConnectLink(env.DB, user.id);
        await expireConnectLinks(env.DB);
        expect(await bindClipConnectLink(env.DB, token, 'the-state')).toBeNull();
    });

    test('claimClipConnectLink returns the user ID of the bound link once, then null', async () => {
        const env = makePortalEnv();
        const user = await owner(env);
        const token = await createClipConnectLink(env.DB, user.id);
        await bindClipConnectLink(env.DB, token, 'the-state');
        expect(await claimClipConnectLink(env.DB, 'the-state')).toBe(user.id);
        expect(await claimClipConnectLink(env.DB, 'the-state')).toBeNull();
        expect(await connectLinkRows(env.DB)).toEqual([]);
    });

    test('claimClipConnectLink returns null for another state, and for a link that is not bound', async () => {
        const env = makePortalEnv();
        const user = await owner(env);
        const token = await createClipConnectLink(env.DB, user.id);
        expect(await claimClipConnectLink(env.DB, 'the-state')).toBeNull();
        await bindClipConnectLink(env.DB, token, 'the-state');
        expect(await claimClipConnectLink(env.DB, 'other-state')).toBeNull();
        expect(await connectLinkRows(env.DB)).toHaveLength(1);
    });

    test('claimClipConnectLink returns null once the bound link expired', async () => {
        const env = makePortalEnv();
        const user = await owner(env);
        const token = await createClipConnectLink(env.DB, user.id);
        await bindClipConnectLink(env.DB, token, 'the-state');
        await expireConnectLinks(env.DB);
        expect(await claimClipConnectLink(env.DB, 'the-state')).toBeNull();
    });

    test('deleting the user deletes the link', async () => {
        const env = makePortalEnv();
        const user = await owner(env);
        await createClipConnectLink(env.DB, user.id);
        await env.DB.prepare('DELETE FROM users WHERE id = ?').bind(user.id).run();
        expect(await connectLinkRows(env.DB)).toEqual([]);
    });
});

describe('the forbidden mark', () => {
    test('setClipForbidden creates the row of a community that has none, with the default settings', async () => {
        await createCommunity(workerEnv.DB, 'main');
        await saveClipAccount(makePortalEnv(), account());
        await setClipForbidden(workerEnv.DB, 'main', '99');
        expect(await row('main')).toMatchObject({ duration: 30, viewer_titles: 1, forbidden: 1 });
    });

    test('setClipForbidden keeps the settings of a community that has a row', async () => {
        await createCommunity(workerEnv.DB, 'main');
        await saveClipAccount(makePortalEnv(), account());
        await saveClipSettings(workerEnv.DB, 'main', { duration: '12', viewerTitles: false });
        await setClipForbidden(workerEnv.DB, 'main', '99');
        expect(await row('main')).toMatchObject({ duration: 12, viewer_titles: 0, forbidden: 1 });
    });

    test('setClipForbidden saves nothing when the account that tried is not the connected account', async () => {
        await createCommunity(workerEnv.DB, 'main');
        await setClipForbidden(workerEnv.DB, 'main', '99');
        expect(await row('main')).toBeNull();
        await saveClipAccount(makePortalEnv(), account({ twitchUserId: '100' }));
        await setClipForbidden(workerEnv.DB, 'main', '99');
        expect(await row('main')).toBeNull();
    });

    test('clearClipForbidden clears the mark of one community only', async () => {
        await createCommunity(workerEnv.DB, 'main');
        await createCommunity(workerEnv.DB, 'other');
        await saveClipAccount(makePortalEnv(), account());
        await setClipForbidden(workerEnv.DB, 'main', '99');
        await setClipForbidden(workerEnv.DB, 'other', '99');
        await clearClipForbidden(workerEnv.DB, 'main');
        expect((await row('main')).forbidden).toBe(0);
        expect((await row('other')).forbidden).toBe(1);
    });

    test('clearClipForbidden does nothing for a community with no row', async () => {
        await createCommunity(workerEnv.DB, 'main');
        await clearClipForbidden(workerEnv.DB, 'main');
        expect(await row('main')).toBeNull();
    });
});

describe('setClipTokenBroken', () => {
    test('marks the account that has this ciphertext', async () => {
        const env = makePortalEnv();
        await saveClipAccount(env, account());
        await setClipTokenBroken(env.DB, await ciphertextOf());
        expect((await clipAccountRow(env.DB)).token_broken).toBe(1);
    });

    test('does not mark an account that was replaced after the caller read its tokens', async () => {
        const env = makePortalEnv();
        await saveClipAccount(env, account());
        const oldCiphertext = await ciphertextOf();
        await clearClipAccount(env.DB);
        await saveClipAccount(env, account({ twitchUserId: '100' }));
        await setClipTokenBroken(env.DB, oldCiphertext);
        expect((await clipAccountRow(env.DB)).token_broken).toBe(0);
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
    test('revokes the tokens, deletes the account, and keeps the settings', async () => {
        const env = makePortalEnv();
        await createCommunity(env.DB, 'main');
        await saveClipSettings(env.DB, 'main', { duration: '12', viewerTitles: true });
        await saveClipAccount(env, account());
        const calls = [];
        network.use(twitchRevokeHandler({}, calls));
        await removeClipAccount(env);
        expect(calls.map((call) => new URLSearchParams(call.body).get('token'))).toEqual(['the-access-token', 'the-refresh-token']);
        expect(await clipAccountRow(env.DB)).toBeNull();
        expect(await getClipAccount(env.DB)).toBeNull();
        expect(await row('main')).toMatchObject({ duration: 12, viewer_titles: 1 });
    });

    test('deletes the saved clips of every community, and clears every forbidden mark', async () => {
        const env = makePortalEnv();
        await createCommunity(env.DB, 'main');
        await createCommunity(env.DB, 'other');
        await saveClipAccount(env, account());
        await recordClip(env.DB, 'main', { ...CLIP, clipId: 'mine', twitchUserId: '99' });
        await recordClip(env.DB, 'other', { ...CLIP, clipId: 'theirs', twitchUserId: '99' });
        await setClipForbidden(env.DB, 'main', '99');
        await setClipForbidden(env.DB, 'other', '99');
        network.use(twitchRevokeHandler());
        await removeClipAccount(env);
        expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM clips').first()).n).toBe(0);
        expect((await row('main')).forbidden).toBe(0);
        expect((await row('other')).forbidden).toBe(0);
    });

    test('still deletes the account when the revoke fails', async () => {
        const env = makePortalEnv();
        await saveClipAccount(env, account());
        vi.spyOn(console, 'error').mockImplementation(() => {});
        network.use(twitchRevokeHandler({ status: 500 }));
        await removeClipAccount(env);
        expect(await clipAccountRow(env.DB)).toBeNull();
    });

    test('still deletes the account when the ciphertext cannot be decrypted', async () => {
        const env = makePortalEnv();
        await insertClipAccount(env.DB, 'garbage');
        vi.spyOn(console, 'error').mockImplementation(() => {});
        await removeClipAccount(env);
        expect(await clipAccountRow(env.DB)).toBeNull();
    });

    test('an invalid access token is replaced by a refresh, and the new access token and both refresh tokens are revoked', async () => {
        const env = makePortalEnv();
        await saveClipAccount(env, account());
        const calls = [];
        network.use(twitchRevokeHandler({ statuses: [400, 200, 200, 200] }, calls), twitchTokenHandler());
        await removeClipAccount(env);
        expect(calls.map((call) => new URLSearchParams(call.body).get('token'))).toEqual(['the-access-token', 'twitch-access-token', 'the-refresh-token', 'r']);
    });

    test('does nothing at Twitch without an account, a key, or a Twitch app', async () => {
        const env = makePortalEnv();
        const calls = [];
        network.use(twitchRevokeHandler({}, calls));
        await removeClipAccount(env);
        await saveClipAccount(env, account());
        await removeClipAccount({ ...env, TOKEN_ENCRYPTION_KEY: undefined });
        await saveClipAccount(env, account());
        await removeClipAccount({ ...env, TWITCH_CLIENT_ID: undefined });
        expect(calls.length).toBe(0);
        expect(await clipAccountRow(env.DB)).toBeNull();
    });
});

describe('decryptTokens', () => {
    const TOKENS = { accessToken: 'a', refreshToken: 'r', expiresAt: NOW };

    test('returns stored tokens that are usable', async () => {
        const env = makePortalEnv();
        expect(await decryptTokens(env, await encryptTokens(env, TOKENS))).toEqual(TOKENS);
    });

    test.each([
        ['an empty access token', { accessToken: '' }],
        ['an access token that is not text', { accessToken: 42 }],
        ['an empty refresh token', { refreshToken: '' }],
        ['a refresh token that is not text', { refreshToken: 42 }],
        ['an expiry that is not a number', { expiresAt: 'soon' }],
    ])('refuses stored tokens with %s', async (name, change) => {
        const env = makePortalEnv();
        const ciphertext = await encryptTokens(env, { ...TOKENS, ...change });
        await expect(decryptTokens(env, ciphertext)).rejects.toThrow('The stored tokens are not usable.');
    });
});

describe('getClipAccessToken', () => {
    async function connected(overrides) {
        const env = makePortalEnv();
        await saveClipAccount(env, account(overrides));
        return env;
    }

    const brokenFlag = async (env) => (await clipAccountRow(env.DB)).token_broken;

    test('returns the stored token and the account without a request when it is not near expiry', async () => {
        const env = await connected();
        expect(await getClipAccessToken(env)).toEqual({ accessToken: 'the-access-token', ciphertext: await ciphertextOf(), twitchUserId: '99' });
    });

    test('no account gives unavailable noAccount', async () => {
        expect(await getClipAccessToken(makePortalEnv())).toEqual({ unavailable: 'noAccount' });
    });

    test.each([
        ['no encryption key', { TOKEN_ENCRYPTION_KEY: undefined }],
        ['no Twitch app', { TWITCH_CLIENT_ID: undefined }],
    ])('%s gives unavailable setup, and does not mark the account', async (name, missing) => {
        const env = await connected();
        expect(await getClipAccessToken({ ...env, ...missing })).toEqual({ unavailable: 'setup' });
        expect(await brokenFlag(env)).toBe(0);
    });

    test('refreshes a token that expires within 5 minutes, and saves the new tokens', async () => {
        const env = await connected({ expiresAt: Date.now() + 4 * 60 * 1000 });
        const calls = [];
        network.use(twitchTokenHandler({ json: { access_token: 'fresh-a', refresh_token: 'fresh-r', token_type: 'bearer', expires_in: 3600, scope: [] } }, calls));
        const refreshed = await getClipAccessToken(env);
        expect(refreshed.accessToken).toBe('fresh-a');
        expect(refreshed.twitchUserId).toBe('99');
        expect(refreshed.ciphertext).toBe(await ciphertextOf());
        expect(new URLSearchParams(calls[0].body).get('refresh_token')).toBe('the-refresh-token');
        // The next call uses the saved token.
        expect((await getClipAccessToken(env)).accessToken).toBe('fresh-a');
        expect(calls.length).toBe(1);
    });

    test('forceRefresh refreshes a token that has not expired', async () => {
        const env = await connected();
        const calls = [];
        network.use(twitchTokenHandler({}, calls));
        expect((await getClipAccessToken(env, { forceRefresh: true })).accessToken).toBe('twitch-access-token');
        expect(calls.length).toBe(1);
    });

    test('throws if a skipped save finds the old tokens still stored', async () => {
        // A real database cannot do this. The fake save reports 0 changes, so the old tokens stay stored.
        const env = await connected({ expiresAt: Date.now() - 1000 });
        network.use(twitchTokenHandler());
        const db = {
            prepare: (sql) => (sql.startsWith('UPDATE clip_account SET token_ciphertext')
                ? { bind: () => ({ run: async () => ({ meta: { changes: 0 } }) }) }
                : env.DB.prepare(sql)),
        };
        await expect(getClipAccessToken({ ...env, DB: db })).rejects.toThrow('The clip tokens did not change after a skipped save.');
    });

    const FRESH_TOKENS = { access_token: 'fresh-a', refresh_token: 'fresh-r', token_type: 'bearer', expires_in: 3600, scope: [] };

    test('does not save the refreshed tokens over an account that was connected during the refresh, and uses the stored tokens', async () => {
        const env = await connected({ expiresAt: Date.now() - 1000 });
        network.use(http.post(TOKEN_URLS.twitch, async () => {
            await clearClipAccount(env.DB);
            await saveClipAccount(env, account({ twitchUserId: '77', accessToken: 'other-a', refreshToken: 'other-r' }));
            return HttpResponse.json(FRESH_TOKENS);
        }));
        const result = await getClipAccessToken(env);
        expect(result).toEqual({ accessToken: 'other-a', ciphertext: await ciphertextOf(), twitchUserId: '77' });
        expect((await getClipAccessToken(env)).accessToken).toBe('other-a');
    });

    test('says there is no account when the account was removed during a refresh that worked', async () => {
        const env = await connected({ expiresAt: Date.now() - 1000 });
        network.use(http.post(TOKEN_URLS.twitch, async () => {
            await clearClipAccount(env.DB);
            return HttpResponse.json(FRESH_TOKENS);
        }));
        expect(await getClipAccessToken(env)).toEqual({ unavailable: 'noAccount' });
    });

    test('uses the stored tokens, and does not mark the account, when the refresh token was refused because another request refreshed first', async () => {
        const env = await connected({ expiresAt: Date.now() - 1000 });
        network.use(http.post(TOKEN_URLS.twitch, async () => {
            // The other request saves new tokens, so the refresh token that this request used is old.
            await env.DB
                .prepare('UPDATE clip_account SET token_ciphertext = ?')
                .bind(await encryptTokens(env, { accessToken: 'newer-a', refreshToken: 'newer-r', expiresAt: Date.now() + HOUR_MS }))
                .run();
            return HttpResponse.json({ status: 400, message: 'Invalid refresh token' }, { status: 400 });
        }));
        const result = await getClipAccessToken(env);
        expect(result).toEqual({ accessToken: 'newer-a', ciphertext: await ciphertextOf(), twitchUserId: '99' });
        expect(await brokenFlag(env)).toBe(0);
    });

    test('says there is no account when the account was removed during a refresh that was refused', async () => {
        const env = await connected({ expiresAt: Date.now() - 1000 });
        network.use(http.post(TOKEN_URLS.twitch, async () => {
            await clearClipAccount(env.DB);
            return HttpResponse.json({ status: 400, message: 'Invalid refresh token' }, { status: 400 });
        }));
        expect(await getClipAccessToken(env)).toEqual({ unavailable: 'noAccount' });
    });

    test('a rejected refresh marks the account as broken', async () => {
        const env = await connected({ expiresAt: Date.now() - 1000 });
        network.use(twitchTokenHandler({ status: 400, json: { status: 400, message: 'Invalid refresh token' } }));
        expect(await getClipAccessToken(env)).toEqual({ unavailable: 'reconnect' });
        expect(await brokenFlag(env)).toBe(1);
    });

    test('a broken account returns at once, with no request', async () => {
        const env = await connected({ expiresAt: Date.now() - 1000 });
        await setClipTokenBroken(env.DB, await ciphertextOf());
        expect(await getClipAccessToken(env)).toEqual({ unavailable: 'reconnect' });
    });

    test('a refresh that works clears a broken mark that was set while it ran', async () => {
        const env = await connected({ expiresAt: Date.now() - 1000 });
        const marked = await ciphertextOf();
        network.use(http.post(TOKEN_URLS.twitch, async () => {
            await setClipTokenBroken(env.DB, marked);
            return HttpResponse.json(FRESH_TOKENS);
        }));
        expect((await getClipAccessToken(env)).accessToken).toBe('fresh-a');
        expect(await brokenFlag(env)).toBe(0);
    });

    test('a token that cannot be decrypted is a setup problem, is logged without the text, and does not mark the account', async () => {
        const env = await connected();
        const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
        await env.DB.prepare("UPDATE clip_account SET token_ciphertext = 'garbage'").run();
        expect(await getClipAccessToken(env)).toEqual({ unavailable: 'setup' });
        expect(await brokenFlag(env)).toBe(0);
        expect(errors).toHaveBeenCalled();
        expect(JSON.stringify(errors.mock.calls)).not.toContain('garbage');
    });

    test('a wrong encryption key is a setup problem too, and does not mark the account', async () => {
        const env = await connected();
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const otherKey = 'BAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=';
        expect(await getClipAccessToken({ ...env, TOKEN_ENCRYPTION_KEY: otherKey })).toEqual({ unavailable: 'setup' });
        expect(await brokenFlag(env)).toBe(0);
    });

    test('a forbidden mark of a community does not stop the token being used', async () => {
        const env = await connected();
        await createCommunity(env.DB, 'main');
        await setClipForbidden(env.DB, 'main', '99');
        expect((await getClipAccessToken(env)).accessToken).toBe('the-access-token');
    });

    test('a network error throws and leaves the account alone', async () => {
        const env = await connected({ expiresAt: Date.now() - 1000 });
        network.use(twitchTokenHandler({ status: 500, json: {} }));
        await expect(getClipAccessToken(env)).rejects.toThrow();
        expect(await brokenFlag(env)).toBe(0);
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
        await saveClipAccount(env, account());
        const clip = { ...CLIP, clipId: 'abc', twitchUserId: '99' };
        await recordClip(env.DB, 'main', clip);
        await recordClip(env.DB, 'main', clip);
        expect((await listRecentClips(env.DB, 'main', Date.now())).length).toBe(1);
    });

    test('recordClip saves nothing when the account that made the clip was removed or replaced', async () => {
        const env = makePortalEnv();
        await createCommunity(env.DB, 'main');
        await saveClipAccount(env, account());
        const clip = { ...CLIP, twitchUserId: '99' };
        await clearClipAccount(env.DB);
        await recordClip(env.DB, 'main', { ...clip, clipId: 'removed' });
        await saveClipAccount(env, account({ twitchUserId: '100' }));
        await recordClip(env.DB, 'main', { ...clip, clipId: 'replaced' });
        expect((await listRecentClips(env.DB, 'main', Date.now())).length).toBe(0);
    });

    test('recordClip saves the clip after the tokens of the same account were refreshed', async () => {
        const env = makePortalEnv();
        await createCommunity(env.DB, 'main');
        await saveClipAccount(env, account());
        await env.DB.prepare("UPDATE clip_account SET token_ciphertext = 'refreshed'").run();
        await recordClip(env.DB, 'main', { ...CLIP, clipId: 'abc', twitchUserId: '99' });
        expect((await listRecentClips(env.DB, 'main', Date.now())).length).toBe(1);
    });

    describe('channelChangeStatements', () => {
        // Two communities with a clip each, and the account connected. `main` has the channel 10.
        async function channelSetup(forbidden) {
            const env = makePortalEnv();
            await saveClipAccount(env, account());
            for (const id of ['main', 'other']) {
                await createCommunity(env.DB, id);
                await env.DB.prepare('INSERT INTO clips (community_id, clip_id) VALUES (?, ?)').bind(id, `clip-${id}`).run();
                if (forbidden) {
                    await setClipForbidden(env.DB, id, '99');
                }
            }
            await env.DB.prepare("UPDATE communities SET twitch_channel_id = '10', twitch_channel_name = 'Chan' WHERE id = 'main'").run();
            return env;
        }

        const clipIds = async (env) => (await env.DB.prepare('SELECT clip_id FROM clips').all()).results.map((r) => r.clip_id);

        test('deletes the clips and clears the forbidden mark of the community, and keeps the account and other communities', async () => {
            const env = await channelSetup(true);
            await env.DB.batch(channelChangeStatements(env.DB, 'main', '10'));
            expect(await clipIds(env)).toEqual(['clip-other']);
            expect((await getClipSettings(env.DB, 'main')).forbidden).toBe(false);
            expect((await getClipAccount(env.DB)).displayName).toBe('Clipper');
            expect((await getClipSettings(env.DB, 'other')).forbidden).toBe(true);
        });

        test('works for a removed channel (null)', async () => {
            const env = await channelSetup(true);
            await env.DB.prepare("UPDATE communities SET twitch_channel_id = NULL, twitch_channel_name = NULL WHERE id = 'main'").run();
            await env.DB.batch(channelChangeStatements(env.DB, 'main', null));
            expect(await clipIds(env)).toEqual(['clip-other']);
            expect((await getClipSettings(env.DB, 'main')).forbidden).toBe(false);
        });

        test('changes nothing when the community does not have that channel', async () => {
            const env = await channelSetup(true);
            await env.DB.batch(channelChangeStatements(env.DB, 'main', '11'));
            await env.DB.batch(channelChangeStatements(env.DB, 'main', null));
            expect((await clipIds(env)).sort()).toEqual(['clip-main', 'clip-other']);
            expect((await getClipSettings(env.DB, 'main')).forbidden).toBe(true);
        });

        test('run with setTwitchChannel, they run when the channel is set', async () => {
            const env = await channelSetup(true);
            const result = await setTwitchChannel(env.DB, 'main', { id: '11', name: 'New' }, channelChangeStatements(env.DB, 'main', '11'));
            expect(result).toEqual({ status: 'saved' });
            expect(await clipIds(env)).toEqual(['clip-other']);
            expect((await getClipSettings(env.DB, 'main')).forbidden).toBe(false);
        });

        test('run with setTwitchChannel, they change nothing when another community has the channel', async () => {
            const env = await channelSetup(true);
            await createCommunity(env.DB, 'third');
            await setTwitchChannel(env.DB, 'third', { id: '11', name: 'Taken' });
            const result = await setTwitchChannel(env.DB, 'main', { id: '11', name: 'Taken' }, channelChangeStatements(env.DB, 'main', '11'));
            expect(result.takenBy.id).toBe('third');
            expect((await clipIds(env)).sort()).toEqual(['clip-main', 'clip-other']);
            expect((await getClipSettings(env.DB, 'main')).forbidden).toBe(true);
        });

        test('run with clearTwitchChannel, they run when the channel is removed', async () => {
            const env = await channelSetup(true);
            await clearTwitchChannel(env.DB, 'main', channelChangeStatements(env.DB, 'main', null));
            expect(await clipIds(env)).toEqual(['clip-other']);
            expect((await getClipSettings(env.DB, 'main')).forbidden).toBe(false);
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

    test('deleting a community deletes its clips and settings, and keeps the account', async () => {
        const env = makePortalEnv();
        await createCommunity(env.DB, 'main');
        await saveClipAccount(env, account());
        await recordClip(env.DB, 'main', { ...CLIP, clipId: 'abc', twitchUserId: '99' });
        await setClipForbidden(env.DB, 'main', '99');
        await env.DB.prepare("DELETE FROM communities WHERE id = 'main'").run();
        expect(await row('main')).toBeNull();
        expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM clips').first()).n).toBe(0);
        expect(await getClipAccount(env.DB)).not.toBeNull();
    });
});

describe('the account for the hourly run', () => {
    test('getClipAccountToCheck returns the ciphertext of the connected account', async () => {
        const env = makePortalEnv();
        await saveClipAccount(env, account());
        expect(await getClipAccountToCheck(env.DB)).toEqual({ ciphertext: await ciphertextOf() });
    });

    test('getClipAccountToCheck is null without an account', async () => {
        expect(await getClipAccountToCheck(workerEnv.DB)).toBeNull();
    });

    test('getClipAccountToCheck is null for an account that must be connected again', async () => {
        const env = makePortalEnv();
        await saveClipAccount(env, account());
        await setClipTokenBroken(env.DB, await ciphertextOf());
        expect(await getClipAccountToCheck(env.DB)).toBeNull();
    });

    test('saveClipCheck saves new tokens for a refreshed account', async () => {
        const env = makePortalEnv();
        await saveClipAccount(env, account());
        const before = await clipAccountRow(env.DB);
        await saveClipCheck(env.DB, { oldCiphertext: before.token_ciphertext, outcome: 'refreshed', ciphertext: 'v1.new.text' });
        expect(await clipAccountRow(env.DB)).toMatchObject({ token_ciphertext: 'v1.new.text' });
    });

    test('saveClipCheck marks a broken account', async () => {
        const env = makePortalEnv();
        await saveClipAccount(env, account());
        const before = await clipAccountRow(env.DB);
        await saveClipCheck(env.DB, { oldCiphertext: before.token_ciphertext, outcome: 'broken' });
        expect(await clipAccountRow(env.DB)).toMatchObject({ token_ciphertext: before.token_ciphertext, token_broken: 1 });
    });

    test('saveClipCheck skips an account that changed after the run read it', async () => {
        const env = makePortalEnv();
        await saveClipAccount(env, account());
        const before = await clipAccountRow(env.DB);
        await saveClipCheck(env.DB, { oldCiphertext: 'stale', outcome: 'refreshed', ciphertext: 'v1.stale.text' });
        await saveClipCheck(env.DB, { oldCiphertext: 'stale', outcome: 'broken' });
        expect(await clipAccountRow(env.DB)).toEqual(before);
    });

    test('saveClipCheck changes nothing for a failed check', async () => {
        const env = makePortalEnv();
        await saveClipAccount(env, account());
        const before = await clipAccountRow(env.DB);
        await saveClipCheck(env.DB, { oldCiphertext: before.token_ciphertext, outcome: 'failed' });
        expect(await clipAccountRow(env.DB)).toEqual(before);
    });

    test('saveClipCheck keeps the old tokens for a valid check, and clears a broken mark', async () => {
        const env = makePortalEnv();
        await saveClipAccount(env, account());
        const before = await clipAccountRow(env.DB);
        await setClipTokenBroken(env.DB, before.token_ciphertext);
        await saveClipCheck(env.DB, { oldCiphertext: before.token_ciphertext, outcome: 'valid' });
        expect(await clipAccountRow(env.DB)).toMatchObject({ token_ciphertext: before.token_ciphertext, token_broken: 0 });
    });

    test('saveClipCheck keeps the forbidden marks of the communities', async () => {
        const env = makePortalEnv();
        await createCommunity(env.DB, 'main');
        await saveClipAccount(env, account());
        await setClipForbidden(env.DB, 'main', '99');
        await saveClipCheck(env.DB, { oldCiphertext: await ciphertextOf(), outcome: 'refreshed', ciphertext: 'v1.new.text' });
        expect((await row('main')).forbidden).toBe(1);
    });
});
