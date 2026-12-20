import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { describe, expect, test, vi } from 'vitest';
import worker, * as entry from '../src/index.js';
import { CLIP_MAINTENANCE_CRON, NAME_REFRESH_CRON } from '../src/cron.js';
// Vite reads the file, because the workerd file system has no repo files.
import wranglerConfig from '../wrangler.jsonc?raw';
import { makePortalEnv } from './helpers/portal.js';
import { SECRET, createCommunity } from './helpers/communities.js';
import { makeUser } from './helpers/users.js';
import { network } from './network.js';
import { twitchTokenHandler, twitchUsersHandler } from './helpers/provider-api.js';

async function makeEnv(overrides) {
    const env = makePortalEnv(overrides);
    await createCommunity(env.DB, 'main', SECRET);
    return env;
}

test('the entry file has only a default export', () => {
    expect(Object.keys(entry)).toEqual(['default']);
});

test('requests to ADMIN_HOST go to the portal', async () => {
    const response = await worker.fetch(new Request('https://admin.example.com/'), await makeEnv());
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toMatch(/text\/html/);
    expect(await response.text()).toContain('Sign in');
});

test('requests to any other host go to the bot', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const response = await worker.fetch(new Request(`https://bot.example.com/${SECRET}/run?action=nope`), await makeEnv());
    expect(await response.text()).toBe('Unknown command.');
});

test('the bot path on the admin host is not served by the bot', async () => {
    const response = await worker.fetch(new Request(`https://admin.example.com/${SECRET}/run?action=quote`), await makeEnv());
    expect(response.status).toBe(404);
    expect(await response.text()).toContain('Not found');
});

test('the host must match ADMIN_HOST exactly', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const env = await makeEnv();
    for (const host of ['admin.example.com.evil.test', 'evil-admin.example.com', 'sub.admin.example.com']) {
        const response = await worker.fetch(new Request(`https://${host}/${SECRET}/run?action=nope`), env);
        expect(await response.text(), host).toBe('Unknown command.');
    }
});

test('without ADMIN_HOST every request goes to the bot', async () => {
    const env = await makeEnv({ ADMIN_HOST: undefined });
    const response = await worker.fetch(new Request('https://admin.example.com/'), env);
    expect(response.status).toBe(404);
    expect(await response.text()).toBe('Not found');
});

test('the cron trigger starts the name refresh', async () => {
    const env = await makeEnv();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await makeUser(env.DB, 'twitch', '1', 'Old');
    const tokenRequests = [];
    network.use(twitchTokenHandler({}, tokenRequests), twitchUsersHandler());
    const ctx = createExecutionContext();
    await worker.scheduled({ cron: '17 * * * *', scheduledTime: Date.now() }, env, ctx);
    await waitOnExecutionContext(ctx);
    expect(tokenRequests.length).toBe(1);
});

test('the cron trigger finishes and logs an error when the database fails', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const env = makePortalEnv({ DB: { prepare() { throw new Error('db down'); } }, DISCORD_BOT_TOKEN: 'bot-token-value' });
    const ctx = createExecutionContext();
    await expect(worker.scheduled({ cron: '17 * * * *', scheduledTime: Date.now() }, env, ctx)).resolves.toBeUndefined();
    await waitOnExecutionContext(ctx);
    expect(errors.mock.calls).toEqual([
        ['Channel list failed', { provider: 'twitch', name: 'Error', message: 'db down' }],
        ['Name refresh failed', { provider: 'twitch', name: 'Error', message: 'db down' }],
        ['Name refresh failed', { provider: 'discord', name: 'Error', message: 'db down' }],
    ]);
    const logged = JSON.stringify(errors.mock.calls);
    expect(logged).not.toContain('bot-token-value');
    expect(logged).not.toContain('twitch-client-secret');
});

test('the cron strings match triggers.crons in wrangler.jsonc', () => {
    expect(wranglerConfig).toContain(`"${NAME_REFRESH_CRON}"`);
    expect(wranglerConfig).toContain(`"${CLIP_MAINTENANCE_CRON}"`);
});

test('the clip cron trigger runs the clip maintenance, and not the name refresh', async () => {
    const env = await makeEnv();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await env.DB.prepare("INSERT INTO clips (community_id, clip_id, created_at) VALUES ('main', 'old', '2000-01-01 00:00:00')").run();
    await makeUser(env.DB, 'twitch', '1', 'Old');
    const ctx = createExecutionContext();
    // No network handler: a name refresh would make a token request and fail the test.
    await worker.scheduled({ cron: CLIP_MAINTENANCE_CRON, scheduledTime: Date.now() }, env, ctx);
    await waitOnExecutionContext(ctx);
    expect(JSON.parse(log.mock.calls.at(-1)[0])).toMatchObject({ task: 'clip-maintenance', deleted: 1 });
});

test('an unknown cron trigger logs an error and runs nothing', async () => {
    const env = await makeEnv();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const ctx = createExecutionContext();
    await worker.scheduled({ cron: '1 * * * *', scheduledTime: Date.now() }, env, ctx);
    await waitOnExecutionContext(ctx);
    expect(error).toHaveBeenCalledWith('Unknown cron trigger', { cron: '1 * * * *' });
});

// The URL of a bot request holds the community secret. No console call may show it.
// The Worker is loaded again after the console spies are in place, so middleware that keeps a
// console function when the app is built (such as Hono's logger()) logs into the spies too.
describe('the bot never logs the secret', () => {
    const UNKNOWN_SECRET = 'f'.repeat(SECRET.length);
    const USER_EVERYONE = 'name=night&displayName=Night&provider=twitch&providerId=1&userLevel=everyone';

    async function runAndCollectLogs(url, { method = 'GET', headers = {}, breakQuotes = false } = {}) {
        const calls = [];
        for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
            vi.spyOn(console, level).mockImplementation((...args) => calls.push(...args));
        }
        const env = await makeEnv();
        if (breakQuotes) {
            const realDb = env.DB;
            env.DB = {
                prepare(sql) {
                    if (sql.includes('quotes')) {
                        throw new Error('quotes table is broken');
                    }
                    return realDb.prepare(sql);
                },
            };
        }
        vi.resetModules();
        const { default: freshWorker } = await import('../src/index.js');
        const response = await freshWorker.fetch(new Request(url, { method, headers }), env);
        await response.text();
        return { response, logged: calls.map((arg) => `${String(arg)} ${JSON.stringify(arg)} ${arg?.stack ?? ''}`).join('\n') };
    }

    const base = `https://bot.example.com/${SECRET}/run`;
    const cases = {
        'a successful command': { url: `${base}?action=quote`, status: 200 },
        'an unknown action': { url: `${base}?action=nope`, status: 200 },
        'a moderator-only action that is denied': {
            url: `${base}?action=addquote&text=hello`,
            options: { headers: { 'Nightbot-User': USER_EVERYONE } },
            status: 200,
        },
        'a bad method': { url: `${base}?action=quote`, options: { method: 'POST' }, status: 405 },
        'a HEAD request': { url: `${base}?action=quote`, options: { method: 'HEAD' }, status: 200 },
        'a well-formed secret that is not known': {
            url: `https://bot.example.com/${UNKNOWN_SECRET}/run?action=quote`,
            status: 404,
        },
        'an action that throws': { url: `${base}?action=quote`, options: { breakQuotes: true }, status: 200 },
    };

    for (const [name, { url, options, status }] of Object.entries(cases)) {
        test(name, async () => {
            const { response, logged } = await runAndCollectLogs(url, options);
            expect(response.status).toBe(status);
            expect(logged).not.toContain(SECRET);
            expect(logged).not.toContain(UNKNOWN_SECRET);
        });
    }
});
