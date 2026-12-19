import { describe, expect, test, vi } from 'vitest';
import { env } from 'cloudflare:workers';
import { http, HttpResponse } from 'msw';
import { network } from './network.js';
import {
    DISCORD_USER_URL,
    PROFILE_URLS,
    discordUserHandler,
    recordingHandler,
    twitchTokenHandler,
    twitchUsersHandler,
} from './helpers/provider-api.js';
import { CHANNELS_WARNING_AT, MAX_CHANNELS_PER_RUN, SUBREQUEST_LIMIT } from '../src/limits.js';
import { D1_QUERIES_PER_RUN, refreshNames } from '../src/refresh-names.js';

const HOUR_MS = 60 * 60 * 1000;
const NOW = Date.UTC(2030, 0, 1, 3, 17, 0);

function makeEnv(overrides = {}) {
    return {
        DB: env.DB,
        TWITCH_CLIENT_ID: 'twitch-client',
        TWITCH_CLIENT_SECRET: 'twitch-client-secret',
        ...overrides,
    };
}

// Names of the logins of one provider, as an object of ID -> name.
async function namesOf(db, provider) {
    const { results } = await db.prepare('SELECT provider_user_id, display_name FROM logins WHERE provider = ?').bind(provider).all();
    return Object.fromEntries(results.map((row) => [row.provider_user_id, row.display_name]));
}

// The IDs of the logins of one provider that have a checked time, sorted.
async function checkedIds(db, provider) {
    const { results } = await db.prepare('SELECT provider_user_id FROM logins WHERE provider = ? AND checked_at IS NOT NULL ORDER BY provider_user_id').bind(provider).all();
    return results.map((row) => row.provider_user_id);
}

// Sets the checked time of one login. `time` is in the database format, for example '2030-01-01 03:00:00'.
function setChecked(db, provider, id, time) {
    return db.prepare('UPDATE logins SET checked_at = ? WHERE provider = ? AND provider_user_id = ?').bind(time, provider, id).run();
}

// One user with one login for each ID. Uses batches, because there can be hundreds.
async function addLogins(db, provider, ids) {
    for (let start = 0; start < ids.length; start += 50) {
        const statements = [];
        for (const id of ids.slice(start, start + 50)) {
            statements.push(db.prepare('INSERT INTO users DEFAULT VALUES'));
            statements.push(
                db.prepare('INSERT INTO logins (provider, provider_user_id, user_id, display_name) VALUES (?, ?, last_insert_rowid(), ?)')
                    .bind(provider, id, `old ${id}`)
            );
        }
        await db.batch(statements);
    }
}

// A Helix answer that has the users in `users` (ID -> Helix user fields), for the IDs that were asked.
function helixAnswer(users) {
    return (request) => {
        const ids = new URL(request.url).searchParams.getAll('id');
        return { data: ids.filter((id) => id in users).map((id) => ({ id, ...users[id] })) };
    };
}

// A Discord answer that gives the requested user a new name.
function discordEchoHandler(calls) {
    return discordUserHandler({ json: (request) => ({ id: request.url.split('/').pop(), username: 'new' }) }, calls);
}

// Every request to Twitch or Discord, in the order they were made. Each is { url, headers, body }.
function recordAllRequests() {
    const calls = [];
    network.use(
        twitchTokenHandler({}, calls),
        twitchUsersHandler({ json: helixAnswer({}) }, calls),
        discordEchoHandler(calls)
    );
    return calls;
}

function quiet() {
    return {
        logs: vi.spyOn(console, 'log').mockImplementation(() => {}),
        errors: vi.spyOn(console, 'error').mockImplementation(() => {}),
    };
}

// The summary that a run logs at the end, as an object.
function summaryOf(logs) {
    const lines = logs.mock.calls.map((call) => JSON.parse(call[0]));
    return lines.find((line) => 'twitch' in line);
}

test('Twitch names are updated from Helix with an app access token', async () => {
    const env = makeEnv();
    quiet();
    await addLogins(env.DB, 'twitch', ['1', '2', '3']);
    const tokenCalls = [];
    const helixCalls = [];
    network.use(
        twitchTokenHandler({ json: { access_token: 'app-token', token_type: 'bearer', expires_in: 100 } }, tokenCalls),
        twitchUsersHandler({ json: helixAnswer({ 1: { login: 'one', display_name: 'One' }, 2: { login: 'two', display_name: '' } }) }, helixCalls)
    );

    await refreshNames(env);

    expect(await namesOf(env.DB, 'twitch')).toEqual({ 1: 'One', 2: 'two', 3: 'old 3' });
    const body = new URLSearchParams(tokenCalls[0].body);
    expect(body.get('grant_type')).toBe('client_credentials');
    expect(body.get('client_id')).toBe('twitch-client');
    expect(body.get('client_secret')).toBe('twitch-client-secret');
    expect(helixCalls.length).toBe(1);
    expect(helixCalls[0].headers.get('Authorization')).toBe('Bearer app-token');
    expect(helixCalls[0].headers.get('Client-Id')).toBe('twitch-client');
    expect(new URL(helixCalls[0].url).searchParams.getAll('id')).toEqual(['1', '2', '3']);
});

test('Twitch lookups use at most 100 IDs per request', async () => {
    const env = makeEnv();
    quiet();
    await addLogins(env.DB, 'twitch', Array.from({ length: 250 }, (_, index) => String(1000 + index)));
    const helixCalls = [];
    network.use(twitchTokenHandler(), twitchUsersHandler({ json: helixAnswer({}) }, helixCalls));

    await refreshNames(env);

    expect(helixCalls.map((call) => new URL(call.url).searchParams.getAll('id').length)).toEqual([100, 100, 50]);
});

test('Twitch names are cleaned like at sign-in: trimmed, cut to 100 characters, and never blank', async () => {
    const env = makeEnv();
    quiet();
    await addLogins(env.DB, 'twitch', ['1', '2']);
    network.use(twitchTokenHandler(), twitchUsersHandler({
        json: helixAnswer({ 1: { display_name: `  ${'x'.repeat(150)}  ` }, 2: { display_name: '   ', login: '' } }),
    }));
    await refreshNames(env);
    expect(await namesOf(env.DB, 'twitch')).toEqual({ 1: 'x'.repeat(100), 2: 'old 2' });
});

test('Twitch is not contacted without client credentials, and the summary says it was skipped', async () => {
    const env = makeEnv({ TWITCH_CLIENT_ID: undefined });
    const { logs } = quiet();
    await addLogins(env.DB, 'twitch', ['1']);
    const calls = recordAllRequests();
    await refreshNames(env);
    expect(calls).toEqual([]);
    expect(await namesOf(env.DB, 'twitch')).toEqual({ 1: 'old 1' });
    expect(summaryOf(logs).twitch).toEqual({ skipped: true });
});

test('Twitch is not contacted when there are no Twitch logins, and the summary is zero', async () => {
    const env = makeEnv();
    const { logs } = quiet();
    const calls = recordAllRequests();
    await refreshNames(env);
    expect(calls).toEqual([]);
    expect(summaryOf(logs).twitch).toEqual({ checked: 0, renamed: 0, failed: 0, channels: { checked: 0, renamed: 0, failed: 0 } });
});

test('a failed Twitch token request changes nothing, marks nothing, logs one error and an error summary, and does not stop Discord', async () => {
    const env = makeEnv({ DISCORD_BOT_TOKEN: 'bot-token' });
    const { logs, errors } = quiet();
    await addLogins(env.DB, 'twitch', ['1']);
    await addLogins(env.DB, 'discord', ['9']);
    network.use(
        twitchTokenHandler({ status: 400, json: { error: 'invalid_client' } }),
        discordUserHandler({ json: { id: '9', username: 'nine', global_name: null } })
    );

    await refreshNames(env);

    expect(await namesOf(env.DB, 'twitch')).toEqual({ 1: 'old 1' });
    expect(await checkedIds(env.DB, 'twitch')).toEqual([]);
    expect(await namesOf(env.DB, 'discord')).toEqual({ 9: 'nine' });
    expect(errors.mock.calls.length).toBe(1);
    expect(summaryOf(logs).twitch).toEqual({ error: true });
});

test('one failed Helix request does not stop the others, and the summary counts it', async () => {
    const env = makeEnv();
    const { logs, errors } = quiet();
    await addLogins(env.DB, 'twitch', Array.from({ length: 150 }, (_, index) => String(1000 + index)));
    let calls = 0;
    network.use(
        twitchTokenHandler(),
        http.get(PROFILE_URLS.twitch, ({ request }) => {
            calls++;
            if (calls === 1) {
                return HttpResponse.json({ message: 'oops' }, { status: 500 });
            }
            return HttpResponse.json(helixAnswer({ 1100: { display_name: 'Second chunk' } })(request));
        })
    );

    await refreshNames(env, { now: NOW });

    const names = await namesOf(env.DB, 'twitch');
    expect(names['1100']).toBe('Second chunk');
    expect(names['1000']).toBe('old 1000');
    expect(errors.mock.calls.length).toBe(1);
    // The 100 logins of the failed request are tried again. The other 50 are checked.
    expect((await checkedIds(env.DB, 'twitch')).length).toBe(50);
    expect(summaryOf(logs).twitch).toEqual({ checked: 50, renamed: 1, failed: 1, channels: { checked: 0, renamed: 0, failed: 0 } });
});

test('Discord is not contacted without DISCORD_BOT_TOKEN, and the summary says it was skipped', async () => {
    const env = makeEnv({ TWITCH_CLIENT_ID: undefined });
    const { logs } = quiet();
    await addLogins(env.DB, 'discord', ['9']);
    const calls = recordAllRequests();
    await refreshNames(env);
    expect(calls).toEqual([]);
    expect(await namesOf(env.DB, 'discord')).toEqual({ 9: 'old 9' });
    expect(summaryOf(logs).discord).toEqual({ skipped: true });
});

test('Discord names come from the users endpoint with the bot token, one request at a time, and the summary counts them', async () => {
    const env = makeEnv({ DISCORD_BOT_TOKEN: 'bot-token' });
    const { logs } = quiet();
    await addLogins(env.DB, 'discord', ['10', '11', '12']);
    const calls = [];
    const users = {
        10: { id: '10', username: 'ten', global_name: 'Ten Global' },
        11: { id: '11', username: 'eleven', global_name: null },
    };
    network.use(http.get(DISCORD_USER_URL, ({ request, params }) => {
        calls.push({ url: request.url, auth: request.headers.get('Authorization') });
        return params.id in users ? HttpResponse.json(users[params.id]) : HttpResponse.json({ message: 'Unknown User' }, { status: 404 });
    }));

    await refreshNames(env);

    // Login 12 is not found, so it is left alone.
    expect(await namesOf(env.DB, 'discord')).toEqual({ 10: 'Ten Global', 11: 'eleven', 12: 'old 12' });
    expect(calls.map((call) => call.url)).toEqual([
        'https://discord.com/api/v10/users/10',
        'https://discord.com/api/v10/users/11',
        'https://discord.com/api/v10/users/12',
    ]);
    expect(calls.every((call) => call.auth === 'Bot bot-token')).toBe(true);
    expect(summaryOf(logs).discord).toEqual({ checked: 3, renamed: 2, failed: 0, stopped: false });
});

test('after a 429, Discord stops until the next hourly run, keeps the names it has already read, and the summary says it stopped', async () => {
    const env = makeEnv({ DISCORD_BOT_TOKEN: 'bot-token' });
    const { logs, errors } = quiet();
    await addLogins(env.DB, 'discord', ['10', '11', '12']);
    const requested = [];
    network.use(http.get(DISCORD_USER_URL, ({ params }) => {
        requested.push(params.id);
        return params.id === '10'
            ? HttpResponse.json({ id: '10', username: 'ten' })
            : HttpResponse.json({ message: 'limited', retry_after: 1.5, global: false }, { status: 429 });
    }));

    await refreshNames(env, { now: NOW });

    expect(requested).toEqual(['10', '11']);
    expect(await namesOf(env.DB, 'discord')).toEqual({ 10: 'ten', 11: 'old 11', 12: 'old 12' });
    expect(errors.mock.calls).toEqual([]);
    // Only the login that was read is marked. The rate-limited one and the one after it are retried.
    expect(await checkedIds(env.DB, 'discord')).toEqual(['10']);
    expect(summaryOf(logs).discord).toEqual({ checked: 1, renamed: 1, failed: 0, stopped: true });
});

test('a second run in the same day takes the next Discord logins', async () => {
    const env = makeEnv({ DISCORD_BOT_TOKEN: 'bot-token' });
    quiet();
    await addLogins(env.DB, 'discord', Array.from({ length: 100 }, (_, index) => String(1000 + index)));
    const perRun = [];
    network.use(http.get(DISCORD_USER_URL, ({ params }) => {
        perRun.at(-1).push(params.id);
        return HttpResponse.json({ id: params.id, username: `new ${params.id}` });
    }));

    for (let run = 0; run < 3; run++) {
        perRun.push([]);
        await refreshNames(env, { now: NOW + run * HOUR_MS });
    }

    expect(perRun.map((ids) => ids.length)).toEqual([35, 35, 30]);
    expect(new Set(perRun.flat()).size).toBe(100);
});

test('Discord logins that were never checked come first, then the oldest, and recent ones are skipped', async () => {
    const env = makeEnv({ DISCORD_BOT_TOKEN: 'bot-token' });
    quiet();
    await addLogins(env.DB, 'discord', ['1', '2', '3', '4']);
    // Checked 30 hours ago, 25 hours ago, and 23 hours ago. Login 4 was never checked.
    await setChecked(env.DB, 'discord', '1', '2030-01-01 00:00:00');
    await setChecked(env.DB, 'discord', '2', '2029-12-31 19:00:00');
    await setChecked(env.DB, 'discord', '3', '2030-01-01 07:00:00');
    const calls = [];
    network.use(discordEchoHandler(calls));

    await refreshNames(env, { now: Date.UTC(2030, 0, 2, 6, 0, 0) });

    // Login 2 is the oldest, so it comes before 1. Login 3 is not due.
    expect(calls.map((call) => call.url.split('/').pop())).toEqual(['4', '2', '1']);
});

test('with nothing due, there are no requests and no token request', async () => {
    const env = makeEnv({ DISCORD_BOT_TOKEN: 'bot-token' });
    quiet();
    await addLogins(env.DB, 'twitch', ['1']);
    await addLogins(env.DB, 'discord', ['10']);
    await setChecked(env.DB, 'twitch', '1', '2030-01-01 05:00:00');
    await setChecked(env.DB, 'discord', '10', '2030-01-01 05:00:00');
    const calls = recordAllRequests();
    await refreshNames(env, { now: Date.UTC(2030, 0, 1, 6, 0, 0) });
    expect(calls).toEqual([]);
});

test('Twitch logins that Twitch did not return are marked as checked', async () => {
    const env = makeEnv();
    quiet();
    await addLogins(env.DB, 'twitch', ['1', '2']);
    network.use(twitchTokenHandler(), twitchUsersHandler({ json: helixAnswer({ 1: { login: 'one', display_name: 'One' } }) }));
    await refreshNames(env, { now: NOW });
    expect(await checkedIds(env.DB, 'twitch')).toEqual(['1', '2']);
});

test('Discord logins that failed with a status, that threw, or that were not reached after a 429 are not marked; 200 and 404 are', async () => {
    const env = makeEnv({ DISCORD_BOT_TOKEN: 'bot-token' });
    quiet();
    await addLogins(env.DB, 'discord', ['1', '2', '3', '4', '5', '6']);
    network.use(http.get(DISCORD_USER_URL, ({ params }) => {
        const answers = {
            1: () => HttpResponse.json({ id: '1', username: 'one' }),
            2: () => HttpResponse.json({ message: 'Unknown User' }, { status: 404 }),
            3: () => HttpResponse.json({ message: 'oops' }, { status: 500 }),
            4: () => HttpResponse.error(),
            5: () => HttpResponse.json({ message: 'limited' }, { status: 429 }),
        };
        return (answers[params.id] ?? answers[1])();
    }));
    await refreshNames(env, { now: NOW });
    // Login 3 got a 500 and login 4 threw. Login 5 was rate limited, and login 6 was never reached.
    expect(await checkedIds(env.DB, 'discord')).toEqual(['1', '2']);
});

test('one run makes at most 44 requests to Twitch and Discord together', async () => {
    const env = makeEnv({ DISCORD_BOT_TOKEN: 'bot-token' });
    quiet();
    await addLogins(env.DB, 'twitch', Array.from({ length: 1000 }, (_, index) => String(1000 + index)));
    await addLogins(env.DB, 'discord', Array.from({ length: 100 }, (_, index) => String(5000 + index)));
    const calls = recordAllRequests();

    await refreshNames(env);

    // 1 token request, 8 Helix requests of 100 IDs, and 35 Discord lookups.
    expect(calls.length).toBe(44);
});

// D1 queries count toward the subrequest limit of a run. A db.batch() is one query.
test('external requests and D1 queries together stay below the limit in a large run with a renamed channel', async () => {
    quiet();
    const realDb = env.DB;
    const twitchIds = Array.from({ length: 800 }, (_, index) => String(1000 + index));
    await addLogins(realDb, 'twitch', twitchIds);
    await addChannels(realDb, { a: { id: '10', name: 'Old channel name' } });
    await addLogins(realDb, 'discord', Array.from({ length: 100 }, (_, index) => String(5000 + index)));
    const users = {};
    for (const id of twitchIds) {
        users[id] = { login: `l${id}`, display_name: `new ${id}` };
    }
    users[10] = { login: 'a', display_name: 'New channel name' };
    const calls = [];
    network.use(
        twitchTokenHandler({}, calls),
        twitchUsersHandler({ json: helixAnswer(users) }, calls),
        discordEchoHandler(calls)
    );
    // Counts each run of a statement as one query, and each batch as one query.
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

    await refreshNames(makeEnv({ DB: countingDb, DISCORD_BOT_TOKEN: 'bot-token' }));

    // The channel takes one of the Helix IDs of the run, so one login less than twitchIds is renamed.
    expect(Object.values(await namesOf(realDb, 'twitch')).filter((name) => name.startsWith('new ')).length).toBe(twitchIds.length - 1);
    expect((await channelNames(realDb)).a).toBe('New channel name');
    // The channel save joins the login save, so the Twitch and Discord queries add up to D1_QUERIES_PER_RUN.
    expect(queries).toBe(D1_QUERIES_PER_RUN);
    expect(calls.length + queries).toBeLessThan(SUBREQUEST_LIMIT);
});

test('logs never contain tokens', async () => {
    const env = makeEnv({ DISCORD_BOT_TOKEN: 'secret-bot-token' });
    const { logs, errors } = quiet();
    await addLogins(env.DB, 'twitch', ['1']);
    await addLogins(env.DB, 'discord', ['10']);
    network.use(
        twitchTokenHandler({ json: { access_token: 'secret-app-token', token_type: 'bearer', expires_in: 1 } }),
        recordingHandler('get', PROFILE_URLS.twitch, { status: 500, json: { message: 'oops' } }),
        discordUserHandler({ status: 500, json: { message: 'oops' } })
    );
    await refreshNames(env);
    expect(errors.mock.calls.length).toBe(2);
    const logged = JSON.stringify([...logs.mock.calls, ...errors.mock.calls]);
    for (const secret of ['secret-bot-token', 'secret-app-token', 'twitch-client-secret']) {
        expect(logged).not.toContain(secret);
    }
});

test('a Twitch login with a bad provider ID is not asked for', async () => {
    const env = makeEnv();
    quiet();
    await addLogins(env.DB, 'twitch', ['1', 'abc']);
    const calls = [];
    network.use(twitchTokenHandler({}, calls), twitchUsersHandler({ json: helixAnswer({ 1: { login: 'one', display_name: 'One' } }) }, calls));
    await refreshNames(env);
    const ids = new URL(calls[1].url).searchParams.getAll('id');
    expect(ids).toEqual(['1']);
    expect(await namesOf(env.DB, 'twitch')).toEqual({ 1: 'One', abc: 'old abc' });
    expect((await checkedIds(env.DB, 'twitch')).sort()).toEqual(['1', 'abc']);
});

test('a Twitch chunk with only bad IDs makes no Helix request, marks them, and logs only a count', async () => {
    const env = makeEnv();
    const { logs } = quiet();
    await addLogins(env.DB, 'twitch', ['abc', 'x/y']);
    const calls = [];
    network.use(twitchTokenHandler({}, calls), twitchUsersHandler({ json: helixAnswer({}) }, calls));
    await refreshNames(env);
    expect(calls.filter((call) => call.url.includes('/helix/'))).toEqual([]);
    expect((await checkedIds(env.DB, 'twitch')).sort()).toEqual(['abc', 'x/y']);
    const logged = logs.mock.calls.map((call) => call[0]);
    expect(logged).toContain(JSON.stringify({ task: 'refresh-names', provider: 'twitch', invalidIds: 2 }));
    expect(logged.join('')).not.toContain('x/y');
});

test('a Discord login with a bad provider ID is not looked up', async () => {
    const env = makeEnv({ DISCORD_BOT_TOKEN: 'bot-token' });
    quiet();
    await addLogins(env.DB, 'discord', ['abc', '10']);
    const calls = [];
    network.use(discordEchoHandler(calls));
    await refreshNames(env);
    expect(calls.map((call) => call.url)).toEqual(['https://discord.com/api/v10/users/10']);
    expect(await namesOf(env.DB, 'discord')).toEqual({ abc: 'old abc', 10: 'new' });
    expect((await checkedIds(env.DB, 'discord')).sort()).toEqual(['10', 'abc']);
});

test('a Discord user with no usable name is left alone, and counts as checked', async () => {
    const env = makeEnv({ DISCORD_BOT_TOKEN: 'bot-token' });
    quiet();
    await addLogins(env.DB, 'discord', ['10']);
    network.use(discordUserHandler({ json: { id: '10', username: '', global_name: '' } }));
    await refreshNames(env, { now: NOW });
    expect(await namesOf(env.DB, 'discord')).toEqual({ 10: 'old 10' });
    expect(await checkedIds(env.DB, 'discord')).toEqual(['10']);
});

test.each([[401], [403]])('a Discord %i stops the lookups for this run, logs once, and marks nothing', async (status) => {
    const env = makeEnv({ DISCORD_BOT_TOKEN: 'bot-token' });
    const { logs, errors } = quiet();
    await addLogins(env.DB, 'discord', ['10', '11', '12']);
    const requested = [];
    network.use(http.get(DISCORD_USER_URL, ({ params }) => {
        requested.push(params.id);
        return HttpResponse.json({ message: 'no' }, { status });
    }));
    await refreshNames(env, { now: NOW });
    expect(requested.length).toBe(1);
    expect(errors.mock.calls).toEqual([['Name refresh stopped', { provider: 'discord', status }]]);
    expect(await checkedIds(env.DB, 'discord')).toEqual([]);
    expect(summaryOf(logs).discord).toEqual({ checked: 0, renamed: 0, failed: 0, stopped: true });
});

test('a Discord 500 is logged, is not marked, does not stop the lookups, and the summary counts it', async () => {
    const env = makeEnv({ DISCORD_BOT_TOKEN: 'bot-token' });
    const { logs, errors } = quiet();
    await addLogins(env.DB, 'discord', ['10', '11']);
    network.use(http.get(DISCORD_USER_URL, ({ params }) => (
        params.id === '10' ? HttpResponse.json({ message: 'oops' }, { status: 500 }) : HttpResponse.json({ id: '11', username: 'eleven' })
    )));
    await refreshNames(env, { now: NOW });
    expect(errors.mock.calls).toEqual([
        ['Name refresh failed', { provider: 'discord', name: 'Error', message: 'Discord user request failed with status 500.' }],
    ]);
    expect(await checkedIds(env.DB, 'discord')).toEqual(['11']);
    expect(summaryOf(logs).discord).toEqual({ checked: 1, renamed: 1, failed: 1, stopped: false });
});

test('a Discord 200 with a body that is not JSON is not marked, and does not stop the lookups', async () => {
    const env = makeEnv({ DISCORD_BOT_TOKEN: 'bot-token' });
    const { errors } = quiet();
    await addLogins(env.DB, 'discord', ['10', '11']);
    network.use(http.get(DISCORD_USER_URL, ({ params }) => (
        params.id === '10' ? new HttpResponse('<html>oops</html>', { status: 200 }) : HttpResponse.json({ id: '11', username: 'eleven' })
    )));
    await refreshNames(env, { now: NOW });
    expect(errors.mock.calls.length).toBe(1);
    expect(await checkedIds(env.DB, 'discord')).toEqual(['11']);
    expect(await namesOf(env.DB, 'discord')).toEqual({ 10: 'old 10', 11: 'eleven' });
});

test('a Twitch answer without a data list is a failure, and marks nothing', async () => {
    const env = makeEnv();
    const { errors } = quiet();
    await addLogins(env.DB, 'twitch', ['1']);
    network.use(twitchTokenHandler(), twitchUsersHandler({ json: { data: 'not a list' } }));
    await refreshNames(env, { now: NOW });
    expect(errors.mock.calls.length).toBe(1);
    expect(await checkedIds(env.DB, 'twitch')).toEqual([]);
});

test('with more than 800 Twitch logins, one run takes 800 and the next takes the rest', async () => {
    const env = makeEnv();
    quiet();
    await addLogins(env.DB, 'twitch', Array.from({ length: 1000 }, (_, index) => String(1000 + index)));
    const asked = [];
    network.use(
        twitchTokenHandler(),
        http.get(PROFILE_URLS.twitch, ({ request }) => {
            asked.push(...new URL(request.url).searchParams.getAll('id'));
            return HttpResponse.json({ data: [] });
        })
    );
    await refreshNames(env, { now: NOW });
    expect(asked.length).toBe(800);
    await refreshNames(env, { now: NOW + HOUR_MS });
    expect(asked.length).toBe(1000);
    expect(new Set(asked).size).toBe(1000);
});

// Adds communities with a Twitch channel. `channels` is an object of community ID -> { id, name }.
async function addChannels(db, channels) {
    for (const [communityId, channel] of Object.entries(channels)) {
        await db
            .prepare('INSERT INTO communities (id, name, secret_hash, twitch_channel_id, twitch_channel_name) VALUES (?, ?, ?, ?, ?)')
            .bind(communityId, communityId, `hash-${communityId}`, channel.id, channel.name)
            .run();
    }
}

// The channel names as an object of community ID -> name.
async function channelNames(db) {
    const { results } = await db.prepare('SELECT id, twitch_channel_name AS name FROM communities ORDER BY id').all();
    return Object.fromEntries(results.map((row) => [row.id, row.name]));
}

test('community channel names are updated with the same token and the same request as the logins', async () => {
    const env = makeEnv();
    const { logs } = quiet();
    await addLogins(env.DB, 'twitch', ['1']);
    await addChannels(env.DB, { a: { id: '10', name: 'Old A' }, b: { id: '20', name: 'Same' } });
    const tokenCalls = [];
    const helixCalls = [];
    network.use(
        twitchTokenHandler({}, tokenCalls),
        twitchUsersHandler({
            json: helixAnswer({
                1: { login: 'one', display_name: 'One' },
                10: { login: 'a', display_name: 'New A' },
                20: { login: 'same', display_name: 'Same' },
            }),
        }, helixCalls)
    );

    await refreshNames(env, { now: NOW });

    expect(tokenCalls.length).toBe(1);
    expect(helixCalls.length).toBe(1);
    expect(new URL(helixCalls[0].url).searchParams.getAll('id').sort()).toEqual(['1', '10', '20']);
    expect(await channelNames(env.DB)).toEqual({ a: 'New A', b: 'Same' });
    expect(await namesOf(env.DB, 'twitch')).toEqual({ 1: 'One' });
    expect(summaryOf(logs).twitch).toEqual({ checked: 1, renamed: 1, failed: 0, channels: { checked: 2, renamed: 1, failed: 0 } });
});

test('an ID that is both a login and a community channel is asked for once', async () => {
    const env = makeEnv();
    quiet();
    await addLogins(env.DB, 'twitch', ['10']);
    await addChannels(env.DB, { a: { id: '10', name: 'Old' } });
    const helixCalls = [];
    network.use(twitchTokenHandler(), twitchUsersHandler({ json: helixAnswer({ 10: { login: 'a', display_name: 'New' } }) }, helixCalls));
    await refreshNames(env, { now: NOW });
    expect(new URL(helixCalls[0].url).searchParams.getAll('id')).toEqual(['10']);
    expect(await channelNames(env.DB)).toEqual({ a: 'New' });
    expect(await namesOf(env.DB, 'twitch')).toEqual({ 10: 'New' });
});

test('a community channel that Twitch did not return keeps its name', async () => {
    const env = makeEnv();
    const { logs } = quiet();
    await addChannels(env.DB, { a: { id: '10', name: 'Kept' } });
    network.use(twitchTokenHandler(), twitchUsersHandler({ json: helixAnswer({}) }));
    await refreshNames(env, { now: NOW });
    expect(await channelNames(env.DB)).toEqual({ a: 'Kept' });
    expect(summaryOf(logs).twitch.channels).toEqual({ checked: 1, renamed: 0, failed: 0 });
});

test('a failed Helix request leaves its channels alone and counts them as failed', async () => {
    const env = makeEnv();
    const { logs, errors } = quiet();
    await addChannels(env.DB, { a: { id: '10', name: 'Kept' } });
    network.use(twitchTokenHandler(), twitchUsersHandler({ json: { data: 'no' } }));
    await refreshNames(env, { now: NOW });
    expect(await channelNames(env.DB)).toEqual({ a: 'Kept' });
    expect(errors.mock.calls.length).toBe(1);
    expect(summaryOf(logs).twitch.channels).toEqual({ checked: 0, renamed: 0, failed: 1 });
});

test('a stored channel ID in the wrong format is never sent to Twitch, and the other IDs are still refreshed', async () => {
    const env = makeEnv();
    const { logs } = quiet();
    await addLogins(env.DB, 'twitch', ['1']);
    await addChannels(env.DB, { a: { id: 'bad id', name: 'Kept' }, b: { id: '20', name: 'Old B' } });
    const helixCalls = [];
    network.use(
        twitchTokenHandler(),
        twitchUsersHandler({ json: helixAnswer({ 1: { login: 'one', display_name: 'One' }, 20: { login: 'b', display_name: 'New B' } }) }, helixCalls)
    );
    await refreshNames(env, { now: NOW });
    expect(helixCalls.length).toBe(1);
    expect(new URL(helixCalls[0].url).searchParams.getAll('id').sort()).toEqual(['1', '20']);
    expect(await channelNames(env.DB)).toEqual({ a: 'Kept', b: 'New B' });
    expect(await namesOf(env.DB, 'twitch')).toEqual({ 1: 'One' });
    expect(logs.mock.calls.map((call) => JSON.parse(call[0]))).toContainEqual({ task: 'refresh-names', provider: 'twitch', invalidIds: 1 });
    expect(summaryOf(logs).twitch.channels).toEqual({ checked: 1, renamed: 1, failed: 0 });
});

test('a community channel that is removed or replaced during the run is not overwritten', async () => {
    const env = makeEnv();
    quiet();
    await addChannels(env.DB, { a: { id: '10', name: 'Old A' }, b: { id: '20', name: 'Old B' } });
    network.use(
        twitchTokenHandler(),
        http.get(PROFILE_URLS.twitch, async ({ request }) => {
            // The user changes the channels while the request is in flight.
            await env.DB.batch([
                env.DB.prepare("UPDATE communities SET twitch_channel_id = NULL, twitch_channel_name = NULL WHERE id = 'a'"),
                env.DB.prepare("UPDATE communities SET twitch_channel_id = '30', twitch_channel_name = 'Chosen' WHERE id = 'b'"),
            ]);
            return HttpResponse.json(helixAnswer({ 10: { login: 'a', display_name: 'New A' }, 20: { login: 'b', display_name: 'New B' } })(request));
        })
    );
    await refreshNames(env, { now: NOW });
    expect(await channelNames(env.DB)).toEqual({ a: null, b: 'Chosen' });
});

test('with more than 100 community channels, one run asks for 100 of them', async () => {
    const env = makeEnv();
    quiet();
    const channels = {};
    for (let index = 0; index < 101; index++) {
        channels[`c${index}`] = { id: String(1000 + index), name: 'x' };
    }
    await addChannels(env.DB, channels);
    const helixCalls = [];
    network.use(twitchTokenHandler(), twitchUsersHandler({ json: helixAnswer({}) }, helixCalls));
    await refreshNames(env, { now: NOW });
    expect(helixCalls.map((call) => new URL(call.url).searchParams.getAll('id').length)).toEqual([100]);
});

test('a full run with channels makes 44 requests', async () => {
    const env = makeEnv({ DISCORD_BOT_TOKEN: 'bot-token' });
    quiet();
    await addLogins(env.DB, 'twitch', Array.from({ length: 1000 }, (_, index) => String(1000 + index)));
    await addLogins(env.DB, 'discord', Array.from({ length: 100 }, (_, index) => String(5000 + index)));
    await addChannels(env.DB, { a: { id: '10', name: 'A' } });
    const calls = recordAllRequests();
    await refreshNames(env, { now: NOW });
    expect(calls.length).toBe(44);
});

test('the channel names are saved in the same batch as the login names', async () => {
    const env = makeEnv();
    quiet();
    await addLogins(env.DB, 'twitch', ['1']);
    await addChannels(env.DB, { a: { id: '10', name: 'Old A' } });
    network.use(twitchTokenHandler(), twitchUsersHandler({ json: helixAnswer({ 1: { login: 'one', display_name: 'One' }, 10: { login: 'a', display_name: 'New A' } }) }));
    const batch = vi.spyOn(env.DB, 'batch');
    await refreshNames(env, { now: NOW });
    expect(batch).toHaveBeenCalledTimes(1);
    expect(await channelNames(env.DB)).toEqual({ a: 'New A' });
    expect(await namesOf(env.DB, 'twitch')).toEqual({ 1: 'One' });
});

test('a failing list of channels is logged, and the logins are still refreshed', async () => {
    const env = makeEnv();
    const { errors } = quiet();
    await addLogins(env.DB, 'twitch', ['1']);
    network.use(twitchTokenHandler(), twitchUsersHandler({ json: helixAnswer({ 1: { login: 'one', display_name: 'One' } }) }));
    const failingDb = new Proxy(env.DB, {
        get(target, name) {
            if (name === 'prepare') {
                return (sql) => {
                    if (sql.includes('twitch_channel_id IS NOT NULL')) {
                        throw new Error('D1 is down');
                    }
                    return target.prepare(sql);
                };
            }
            const value = target[name];
            return typeof value === 'function' ? value.bind(target) : value;
        },
    });
    await refreshNames({ ...env, DB: failingDb }, { now: NOW });
    expect(await namesOf(env.DB, 'twitch')).toEqual({ 1: 'One' });
    expect(errors.mock.calls).toEqual([['Channel list failed', { provider: 'twitch', name: 'Error', message: 'D1 is down' }]]);
});

describe('the channel limit warning', () => {
    async function runWithChannels(total) {
        const env = makeEnv();
        quiet();
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const channels = {};
        for (let index = 0; index < total; index++) {
            channels[`c${index}`] = { id: String(1000 + index), name: 'x' };
        }
        await addChannels(env.DB, channels);
        network.use(twitchTokenHandler(), twitchUsersHandler({ json: helixAnswer({}) }));
        await refreshNames(env, { now: NOW });
        return warn;
    }

    test('warns only that the limit is near at exactly the limit', async () => {
        const warn = await runWithChannels(MAX_CHANNELS_PER_RUN);
        expect(warn).toHaveBeenCalledTimes(1);
        expect(JSON.parse(warn.mock.calls[0][0]).warning).toBe('channel-limit-near');
    });

    test('does not warn below the banner threshold', async () => {
        const warn = await runWithChannels(CHANNELS_WARNING_AT - 1);
        expect(warn).not.toHaveBeenCalled();
    });

    test('warns at the banner threshold, with the count and the limit', async () => {
        const warn = await runWithChannels(CHANNELS_WARNING_AT);
        expect(warn).toHaveBeenCalledTimes(1);
        expect(JSON.parse(warn.mock.calls[0][0])).toEqual({
            task: 'refresh-names',
            warning: 'channel-limit-near',
            count: CHANNELS_WARNING_AT,
            limit: MAX_CHANNELS_PER_RUN,
        });
        expect(JSON.stringify(warn.mock.calls)).not.toContain('twitch-client');
    });

    test('warns that the limit is reached when channels may be left out', async () => {
        const warn = await runWithChannels(MAX_CHANNELS_PER_RUN + 1);
        expect(warn).toHaveBeenCalledTimes(1);
        expect(JSON.parse(warn.mock.calls[0][0])).toEqual({
            task: 'refresh-names',
            warning: 'channel-limit-reached',
            count: MAX_CHANNELS_PER_RUN + 1,
            limit: MAX_CHANNELS_PER_RUN,
        });
    });
});
