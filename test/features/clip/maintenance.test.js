import { describe, expect, test, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { env as workerEnv } from 'cloudflare:workers';
import { network } from '../../network.js';
import { failingDb } from '../../helpers/clip.js';
import { createCommunity } from '../../helpers/communities.js';
import { twitchTokenHandler, twitchValidateHandler } from '../../helpers/provider-api.js';
import { TEST_ENCRYPTION_KEY, makePortalEnv } from '../../helpers/portal.js';
import { runClipMaintenance } from '../../../src/features/clip/maintenance.js';
import { SUBREQUEST_LIMIT } from '../../../src/limits.js';
import { CLIP_ACCOUNTS_PER_RUN, CLIP_ACCOUNTS_WARNING_AT } from '../../../src/limits.js';
import { getClipAccessToken, saveClipAccount, setClipProblem } from '../../../src/features/clip/store.js';

const NOW = Date.UTC(2030, 0, 2, 3, 47, 0);

async function connect(env, id, { accessToken = `access-${id}`, expiresAt = NOW + 3600 * 1000, checkedAt } = {}) {
    await createCommunity(env.DB, id);
    await saveClipAccount(env, id, { twitchUserId: '1', displayName: 'C', accessToken, refreshToken: `refresh-${id}`, expiresAt });
    if (checkedAt !== undefined) {
        await env.DB.prepare('UPDATE clip_settings SET checked_at = ? WHERE community_id = ?').bind(checkedAt, id).run();
    }
}

function row(id) {
    return workerEnv.DB.prepare('SELECT * FROM clip_settings WHERE community_id = ?').bind(id).first();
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

test('a valid token is validated and marked as checked, with no refresh', async () => {
    const { log } = logSpies();
    const env = makePortalEnv();
    await connect(env, 'a');
    const validateCalls = [];
    const tokenCalls = [];
    network.use(twitchValidateHandler({}, validateCalls), twitchTokenHandler({}, tokenCalls));
    const before = await row('a');
    await runClipMaintenance(env, { now: NOW });
    expect(validateCalls[0].headers.get('Authorization')).toBe('OAuth access-a');
    expect(tokenCalls.length).toBe(0);
    const after = await row('a');
    expect(after.token_ciphertext).toBe(before.token_ciphertext);
    expect(after.checked_at).toBe('2030-01-02 03:47:00');
    expect(summaryOf(log)).toEqual({ task: 'clip-maintenance', deleted: 0, checked: 1, refreshed: 0, broken: 0, failed: 0 });
});

test('an expired token is refreshed without a validate request, and the new tokens are saved', async () => {
    const { log } = logSpies();
    const env = makePortalEnv();
    await connect(env, 'a', { expiresAt: NOW - 1000 });
    const validateCalls = [];
    network.use(twitchValidateHandler({}, validateCalls), twitchTokenHandler({ json: { access_token: 'fresh', refresh_token: 'fresh-r', token_type: 'bearer', expires_in: 3600, scope: [] } }));
    await runClipMaintenance(env, { now: NOW });
    expect(validateCalls.length).toBe(0);
    expect((await getClipAccessToken(env, 'a')).accessToken).toBe('fresh');
    expect(summaryOf(log)).toMatchObject({ checked: 1, refreshed: 1 });
});

test('a token that validate refuses is refreshed', async () => {
    logSpies();
    const env = makePortalEnv();
    await connect(env, 'a');
    const tokenCalls = [];
    network.use(twitchValidateHandler({ status: 401, json: {} }), twitchTokenHandler({}, tokenCalls));
    await runClipMaintenance(env, { now: NOW });
    expect(tokenCalls.length).toBe(1);
    expect((await getClipAccessToken(env, 'a')).accessToken).toBe('twitch-access-token');
});

test('a rejected refresh marks the account as broken, and it is not checked again', async () => {
    const { log } = logSpies();
    const env = makePortalEnv();
    await connect(env, 'a', { expiresAt: NOW - 1000 });
    network.use(twitchTokenHandler({ status: 400, json: { status: 400, message: 'Invalid refresh token' } }));
    await runClipMaintenance(env, { now: NOW });
    expect((await row('a')).token_problem).toBe('token');
    expect(summaryOf(log)).toMatchObject({ checked: 1, broken: 1 });
    await runClipMaintenance(env, { now: NOW });
    expect(summaryOf(log)).toMatchObject({ checked: 0, broken: 0 });
});

test('a rejected refresh with another message does not mark the account, and the account is retried next run', async () => {
    const { log } = logSpies();
    const env = makePortalEnv();
    await connect(env, 'a', { expiresAt: NOW - 1000 });
    network.use(twitchTokenHandler({ status: 400, json: { status: 400, message: 'invalid client secret' } }));
    await runClipMaintenance(env, { now: NOW });
    expect(summaryOf(log)).toMatchObject({ checked: 0, broken: 0, failed: 1 });
    expect((await row('a')).token_problem).toBeNull();
    await runClipMaintenance(env, { now: NOW });
    expect(summaryOf(log)).toMatchObject({ failed: 1 });
});

test.each([
    ['a ciphertext that cannot be decrypted', {}, async (env) => {
        await env.DB.prepare("UPDATE clip_settings SET token_ciphertext = 'garbage'").run();
    }],
    ['a wrong encryption key', { TOKEN_ENCRYPTION_KEY: 'BAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=' }, async () => {}],
])('%s is a setup fault: it is logged, and the account is not marked', async (name, overrides, change) => {
    const { log, error } = logSpies();
    const env = makePortalEnv();
    await connect(env, 'a');
    await change(env);
    await runClipMaintenance({ ...env, ...overrides }, { now: NOW });
    expect((await row('a')).token_problem).toBeNull();
    expect(summaryOf(log)).toMatchObject({ checked: 0, broken: 0, failed: 1 });
    expect(error).toHaveBeenCalled();
    expect(JSON.stringify(error.mock.calls)).not.toContain('garbage');
    expect(JSON.stringify(error.mock.calls)).not.toContain(TEST_ENCRYPTION_KEY);
});

test('a network error is logged without the token, and the failed check is recorded without marking the account', async () => {
    const { log, error } = logSpies();
    const env = makePortalEnv();
    await connect(env, 'a');
    await connect(env, 'b');
    network.use(http.get('https://id.twitch.tv/oauth2/validate', ({ request }) => {
        if (request.headers.get('Authorization') === 'OAuth access-b') {
            return HttpResponse.error();
        }
        return HttpResponse.json({ user_id: '1' });
    }));
    await runClipMaintenance(env, { now: NOW });
    expect(summaryOf(log)).toMatchObject({ checked: 1, failed: 1, broken: 0 });
    expect((await row('b')).checked_at).toBe('2030-01-02 03:47:00');
    expect((await row('b')).token_problem).toBeNull();
    expect(JSON.stringify(error.mock.calls)).not.toContain('access-b');
});

test('checks at most CLIP_ACCOUNTS_PER_RUN accounts, the oldest check first, with one save batch', async () => {
    const { log } = logSpies();
    const env = makePortalEnv();
    const total = CLIP_ACCOUNTS_PER_RUN + 3;
    for (let i = 0; i < total; i++) {
        // c00 has the oldest check.
        await connect(env, `c${String(i).padStart(2, '0')}`, { checkedAt: `2030-01-01 00:${String(i).padStart(2, '0')}:00` });
    }
    network.use(twitchValidateHandler());
    const batch = vi.spyOn(env.DB, 'batch');
    await runClipMaintenance(env, { now: NOW });
    expect(batch).toHaveBeenCalledTimes(1);
    expect(summaryOf(log)).toMatchObject({ checked: CLIP_ACCOUNTS_PER_RUN });
    const { results } = await env.DB.prepare("SELECT community_id FROM clip_settings WHERE checked_at = '2030-01-02 03:47:00' ORDER BY community_id").all();
    const checked = results.map((r) => r.community_id);
    expect(checked).toEqual(Array.from({ length: CLIP_ACCOUNTS_PER_RUN }, (_, i) => `c${String(i).padStart(2, '0')}`));
});

test('accounts whose check keeps failing do not push the others out', async () => {
    logSpies();
    const env = makePortalEnv();
    const total = CLIP_ACCOUNTS_PER_RUN + 3;
    const idOf = (index) => `c${String(index).padStart(2, '0')}`;
    for (let i = 0; i < total; i++) {
        await connect(env, idOf(i), { checkedAt: `2030-01-01 00:${String(i).padStart(2, '0')}:00`, expiresAt: NOW + 10 * 3600 * 1000 });
    }
    // The first CLIP_ACCOUNTS_PER_RUN accounts fail. The last three answer.
    network.use(http.get('https://id.twitch.tv/oauth2/validate', ({ request }) => {
        const index = Number(request.headers.get('Authorization').slice('OAuth access-c'.length));
        return index < CLIP_ACCOUNTS_PER_RUN ? HttpResponse.error() : HttpResponse.json({ user_id: '1' });
    }));
    await runClipMaintenance(env, { now: NOW });
    await runClipMaintenance(env, { now: NOW + 60 * 60 * 1000 });
    const { results } = await env.DB.prepare("SELECT community_id FROM clip_settings WHERE checked_at = '2030-01-02 04:47:00' ORDER BY community_id").all();
    // The second run checks the three accounts that the first run did not reach, then the oldest of the others.
    const expected = [CLIP_ACCOUNTS_PER_RUN, CLIP_ACCOUNTS_PER_RUN + 1, CLIP_ACCOUNTS_PER_RUN + 2]
        .concat(Array.from({ length: CLIP_ACCOUNTS_PER_RUN - 3 }, (unused, index) => index))
        .map(idOf)
        .sort();
    expect(results.map((r) => r.community_id)).toEqual(expected);
});

test('a failing delete of old clips does not stop the token checks, and is logged', async () => {
    const { log, error } = logSpies();
    const env = makePortalEnv();
    await connect(env, 'a');
    network.use(twitchValidateHandler());
    const db = failingDb(env.DB, 'DELETE FROM clips');
    await runClipMaintenance({ ...env, DB: db }, { now: NOW });
    expect(summaryOf(log)).toMatchObject({ deleted: 0, deleteFailed: true, checked: 1 });
    expect((await row('a')).checked_at).toBe('2030-01-02 03:47:00');
    expect(JSON.stringify(error.mock.calls)).toContain('D1 is down');
});

// D1 queries count toward the limit of subrequests of a run. A db.batch() is one query.
test('the worst case stays within the limit of subrequests: every account needs a validate and a refresh', async () => {
    logSpies();
    const realDb = workerEnv.DB;
    const env = makePortalEnv();
    for (let i = 0; i < CLIP_ACCOUNTS_PER_RUN + 5; i++) {
        await connect(env, `c${String(i).padStart(2, '0')}`);
    }
    const calls = [];
    network.use(
        twitchValidateHandler({ status: 401, json: {} }, calls),
        twitchTokenHandler({}, calls)
    );
    let queries = 0;
    const originals = new Map();
    // A method that the wrapper does not know throws, so a new kind of D1 call is not missed.
    const strict = (target, label) => new Proxy(target, {
        get(object, name) {
            if (typeof name === 'string' && !(name in object)) {
                throw new Error(`The ${label} wrapper does not support ${name}.`);
            }
            return object[name];
        },
    });
    const wrap = (statement) => {
        const wrapped = strict({
            bind: (...values) => wrap(statement.bind(...values)),
            all: () => { queries++; return statement.all(); },
            first: (...args) => { queries++; return statement.first(...args); },
            run: () => { queries++; return statement.run(); },
        }, 'statement');
        originals.set(wrapped, statement);
        return wrapped;
    };
    const countingDb = strict({
        prepare: (sql) => wrap(realDb.prepare(sql)),
        batch: (statements) => { queries++; return realDb.batch(statements.map((statement) => originals.get(statement))); },
    }, 'database');

    await runClipMaintenance({ ...env, DB: countingDb }, { now: NOW });

    expect(calls.length).toBe(CLIP_ACCOUNTS_PER_RUN * 2);
    expect(calls.length + queries).toBeLessThanOrEqual(SUBREQUEST_LIMIT);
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

test('a forbidden problem stays after a successful check', async () => {
    logSpies();
    const env = makePortalEnv();
    await connect(env, 'a');
    await setClipProblem(env.DB, 'a', 'forbidden', (await row('a')).token_ciphertext);
    network.use(twitchValidateHandler());
    await runClipMaintenance(env, { now: NOW });
    expect((await row('a')).token_problem).toBe('forbidden');
});

describe('the account limit warning', () => {
    async function runWithAccounts(total) {
        logSpies();
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const env = makePortalEnv();
        for (let index = 0; index < total; index++) {
            await connect(env, `c${String(index).padStart(2, '0')}`);
        }
        network.use(twitchValidateHandler());
        await runClipMaintenance(env, { now: NOW });
        return warn;
    }

    test('warns only that the limit is near at exactly the limit', async () => {
        const warn = await runWithAccounts(CLIP_ACCOUNTS_PER_RUN);
        expect(warn).toHaveBeenCalledTimes(1);
        expect(JSON.parse(warn.mock.calls[0][0]).warning).toBe('clip-account-limit-near');
    });

    test('does not warn below the banner threshold', async () => {
        expect(await runWithAccounts(CLIP_ACCOUNTS_WARNING_AT - 1)).not.toHaveBeenCalled();
    });

    test('warns at the banner threshold, with the count and the limit', async () => {
        const warn = await runWithAccounts(CLIP_ACCOUNTS_WARNING_AT);
        expect(warn).toHaveBeenCalledTimes(1);
        expect(JSON.parse(warn.mock.calls[0][0])).toEqual({
            task: 'clip-maintenance',
            warning: 'clip-account-limit-near',
            count: CLIP_ACCOUNTS_WARNING_AT,
            limit: CLIP_ACCOUNTS_PER_RUN,
        });
    });

    test('warns that the limit is reached when accounts may be left out', async () => {
        const warn = await runWithAccounts(CLIP_ACCOUNTS_PER_RUN + 1);
        expect(warn).toHaveBeenCalledTimes(1);
        expect(JSON.parse(warn.mock.calls[0][0])).toEqual({
            task: 'clip-maintenance',
            warning: 'clip-account-limit-reached',
            count: CLIP_ACCOUNTS_PER_RUN + 1,
            limit: CLIP_ACCOUNTS_PER_RUN,
        });
    });
});
