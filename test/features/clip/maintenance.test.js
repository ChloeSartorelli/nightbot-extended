import { expect, test, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { env as workerEnv } from 'cloudflare:workers';
import { network } from '../../network.js';
import { clipAccountRow, failingDb } from '../../helpers/clip.js';
import { createCommunity } from '../../helpers/communities.js';
import { twitchTokenHandler, twitchValidateHandler } from '../../helpers/provider-api.js';
import { TEST_ENCRYPTION_KEY, makePortalEnv } from '../../helpers/portal.js';
import { runClipMaintenance } from '../../../src/features/clip/maintenance.js';
import { getClipAccessToken, saveClipAccount, setClipForbidden, setClipTokenBroken } from '../../../src/features/clip/store.js';

const NOW = Date.UTC(2030, 0, 2, 3, 47, 0);

async function connect(env, { accessToken = 'access-token', expiresAt = NOW + 3600 * 1000 } = {}) {
    await saveClipAccount(env, { twitchUserId: '1', displayName: 'C', accessToken, refreshToken: 'refresh-token', expiresAt });
}

function row() {
    return clipAccountRow(workerEnv.DB);
}

function logSpies() {
    return {
        log: vi.spyOn(console, 'log').mockImplementation(() => {}),
        error: vi.spyOn(console, 'error').mockImplementation(() => {}),
    };
}

function summaryOf(log) {
    return JSON.parse(log.mock.calls.at(-1)[0]);
}

test('deletes clip rows that are 24 hours old or more, in every community', async () => {
    const { log } = logSpies();
    const env = makePortalEnv();
    await createCommunity(env.DB, 'a');
    await createCommunity(env.DB, 'b');
    for (const [community, id, at] of [['a', 'old', '2030-01-01 03:00:00'], ['b', 'old', '2030-01-01 01:00:00'], ['a', 'new', '2030-01-02 01:00:00']]) {
        await env.DB.prepare('INSERT INTO clips (community_id, clip_id, created_at) VALUES (?, ?, ?)').bind(community, id, at).run();
    }
    await runClipMaintenance(env, { now: NOW });
    const { results } = await env.DB.prepare('SELECT community_id, clip_id FROM clips').all();
    expect(results).toEqual([{ community_id: 'a', clip_id: 'new' }]);
    expect(summaryOf(log)).toMatchObject({ task: 'clip-maintenance', deleted: 2 });
});

test('deletes a clip row exactly 24 hours old, and keeps one a second newer', async () => {
    logSpies();
    const env = makePortalEnv();
    await createCommunity(env.DB, 'a');
    for (const [id, at] of [['edge', '2030-01-01 03:47:00'], ['newer', '2030-01-01 03:47:01']]) {
        await env.DB.prepare('INSERT INTO clips (community_id, clip_id, created_at) VALUES (?, ?, ?)').bind('a', id, at).run();
    }
    await runClipMaintenance(env, { now: NOW });
    const { results } = await env.DB.prepare('SELECT clip_id FROM clips').all();
    expect(results).toEqual([{ clip_id: 'newer' }]);
});

test('with no account, it makes no Twitch request and reports no check', async () => {
    const { log } = logSpies();
    await runClipMaintenance(makePortalEnv(), { now: NOW });
    expect(summaryOf(log)).toEqual({ task: 'clip-maintenance', deleted: 0, checked: 0, refreshed: 0, broken: 0, failed: 0 });
});

test('a valid token is validated, with no refresh', async () => {
    const { log } = logSpies();
    const env = makePortalEnv();
    await connect(env);
    const validateCalls = [];
    const tokenCalls = [];
    network.use(twitchValidateHandler({}, validateCalls), twitchTokenHandler({}, tokenCalls));
    const before = await row();
    await runClipMaintenance(env, { now: NOW });
    expect(validateCalls[0].headers.get('Authorization')).toBe('OAuth access-token');
    expect(tokenCalls.length).toBe(0);
    const after = await row();
    expect(after.token_ciphertext).toBe(before.token_ciphertext);
    expect(summaryOf(log)).toEqual({ task: 'clip-maintenance', deleted: 0, checked: 1, refreshed: 0, broken: 0, failed: 0 });
});

test('an expired token is refreshed without a validate request, and the new tokens are saved', async () => {
    const { log } = logSpies();
    const env = makePortalEnv();
    await connect(env, { expiresAt: NOW - 1000 });
    const validateCalls = [];
    network.use(twitchValidateHandler({}, validateCalls), twitchTokenHandler({ json: { access_token: 'fresh', refresh_token: 'fresh-r', token_type: 'bearer', expires_in: 3600, scope: [] } }));
    await runClipMaintenance(env, { now: NOW });
    expect(validateCalls.length).toBe(0);
    expect((await getClipAccessToken(env)).accessToken).toBe('fresh');
    expect(summaryOf(log)).toMatchObject({ checked: 1, refreshed: 1 });
});

test('a token that validate refuses is refreshed', async () => {
    logSpies();
    const env = makePortalEnv();
    await connect(env);
    const tokenCalls = [];
    network.use(twitchValidateHandler({ status: 401, json: {} }), twitchTokenHandler({}, tokenCalls));
    await runClipMaintenance(env, { now: NOW });
    expect(tokenCalls.length).toBe(1);
    expect((await getClipAccessToken(env)).accessToken).toBe('twitch-access-token');
});

test('a rejected refresh marks the account as broken, and it is not checked again', async () => {
    const { log } = logSpies();
    const env = makePortalEnv();
    await connect(env, { expiresAt: NOW - 1000 });
    network.use(twitchTokenHandler({ status: 400, json: { status: 400, message: 'Invalid refresh token' } }));
    await runClipMaintenance(env, { now: NOW });
    expect((await row()).token_broken).toBe(1);
    expect(summaryOf(log)).toMatchObject({ checked: 1, broken: 1 });
    await runClipMaintenance(env, { now: NOW });
    expect(summaryOf(log)).toMatchObject({ checked: 0, broken: 0 });
});

test('a rejected refresh with another message does not mark the account, and the account is retried next run', async () => {
    const { log } = logSpies();
    const env = makePortalEnv();
    await connect(env, { expiresAt: NOW - 1000 });
    network.use(twitchTokenHandler({ status: 400, json: { status: 400, message: 'invalid client secret' } }));
    await runClipMaintenance(env, { now: NOW });
    expect(summaryOf(log)).toMatchObject({ checked: 0, broken: 0, failed: 1 });
    expect((await row()).token_broken).toBe(0);
    await runClipMaintenance(env, { now: NOW });
    expect(summaryOf(log)).toMatchObject({ failed: 1 });
});

test.each([
    ['a ciphertext that cannot be decrypted', {}, async (env) => {
        await env.DB.prepare("UPDATE clip_account SET token_ciphertext = 'garbage'").run();
    }],
    ['a wrong encryption key', { TOKEN_ENCRYPTION_KEY: 'BAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=' }, async () => {}],
])('%s is a setup fault: it is logged, and the account is not marked', async (name, overrides, change) => {
    const { log, error } = logSpies();
    const env = makePortalEnv();
    await connect(env);
    await change(env);
    await runClipMaintenance({ ...env, ...overrides }, { now: NOW });
    expect((await row()).token_broken).toBe(0);
    expect(summaryOf(log)).toMatchObject({ checked: 0, broken: 0, failed: 1 });
    expect(error).toHaveBeenCalled();
    expect(JSON.stringify(error.mock.calls)).not.toContain('garbage');
    expect(JSON.stringify(error.mock.calls)).not.toContain(TEST_ENCRYPTION_KEY);
});

test('a network error is logged without the token, and the account is not marked', async () => {
    const { log, error } = logSpies();
    const env = makePortalEnv();
    await connect(env);
    network.use(http.get('https://id.twitch.tv/oauth2/validate', () => HttpResponse.error()));
    await runClipMaintenance(env, { now: NOW });
    expect(summaryOf(log)).toMatchObject({ checked: 0, failed: 1, broken: 0 });
    expect((await row()).token_broken).toBe(0);
    expect(JSON.stringify(error.mock.calls)).not.toContain('access-token');
});

test('a failing delete of old clips does not stop the token check, and is logged', async () => {
    const { log, error } = logSpies();
    const env = makePortalEnv();
    await connect(env);
    network.use(twitchValidateHandler());
    const db = failingDb(env.DB, 'DELETE FROM clips');
    await runClipMaintenance({ ...env, DB: db }, { now: NOW });
    expect(summaryOf(log)).toMatchObject({ deleted: 0, deleteFailed: true, checked: 1 });
    expect(JSON.stringify(error.mock.calls)).toContain('D1 is down');
});

test.each([
    ['TOKEN_ENCRYPTION_KEY', { TOKEN_ENCRYPTION_KEY: undefined }],
    ['TWITCH_CLIENT_SECRET', { TWITCH_CLIENT_SECRET: undefined }],
])('skips the Twitch part without %s, but still deletes old clips', async (name, overrides) => {
    const { log } = logSpies();
    const env = makePortalEnv(overrides);
    await createCommunity(env.DB, 'a');
    await env.DB.prepare("INSERT INTO clips (community_id, clip_id, created_at) VALUES ('a', 'old', '2030-01-01 00:00:00')").run();
    await runClipMaintenance(env, { now: NOW });
    expect(summaryOf(log)).toMatchObject({ deleted: 1, skipped: true });
});

test('a forbidden mark of a community stays after a successful check', async () => {
    logSpies();
    const env = makePortalEnv();
    await createCommunity(env.DB, 'a');
    await connect(env);
    await setClipForbidden(env.DB, 'a', '1');
    network.use(twitchValidateHandler());
    await runClipMaintenance(env, { now: NOW });
    const settings = await env.DB.prepare("SELECT forbidden FROM clip_settings WHERE community_id = 'a'").first();
    expect(settings.forbidden).toBe(1);
});

test('a successful check clears a broken mark that was set after the run read the account', async () => {
    logSpies();
    const env = makePortalEnv();
    await connect(env);
    network.use(http.get('https://id.twitch.tv/oauth2/validate', async () => {
        await setClipTokenBroken(env.DB, (await row()).token_ciphertext);
        return HttpResponse.json({ user_id: '1' });
    }));
    await runClipMaintenance(env, { now: NOW });
    expect((await row()).token_broken).toBe(0);
});
