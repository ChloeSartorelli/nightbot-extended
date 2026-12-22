import { describe, expect, test, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { network } from '../../network.js';
import { clearClipAccount, clipAccountRow, clipSettingsRow, failingDb } from '../../helpers/clip.js';
import { createCommunity } from '../../helpers/communities.js';
import { makePortalEnv } from '../../helpers/portal.js';
import { CLIPS_URL, twitchCreateClipHandler, twitchTokenHandler } from '../../helpers/provider-api.js';
import { commands } from '../../../src/features/clip/commands.js';
import { getClipSettings, saveClipAccount, saveClipSettings, setClipForbidden, listRecentClips } from '../../../src/features/clip/store.js';

const CLIP_URL = 'https://clips.twitch.tv/AwkwardHelplessSalamander';
const CLIP_REPLY = `Clip created: ${CLIP_URL}`;
const USER = { displayName: 'Night  Owl', name: 'night', provider: 'twitch', providerId: '1', userLevel: 'everyone' };

// A community with a channel (ID 555) and a connected account.
async function setup({ channel = true, connect = true, env: overrides } = {}) {
    const env = makePortalEnv(overrides);
    const community = await createCommunity(env.DB, 'main');
    if (channel) {
        await env.DB.prepare("UPDATE communities SET twitch_channel_id = '555', twitch_channel_name = 'chan' WHERE id = 'main'").run();
    }
    if (connect) {
        await saveClipAccount(env, {
            twitchUserId: '99',
            displayName: 'Clipper',
            accessToken: 'the-access-token',
            refreshToken: 'the-refresh-token',
            expiresAt: Date.now() + 3600 * 1000,
        });
    }
    return { env, community };
}

function run({ env, community }, query = {}, user = USER) {
    return commands.clip.run({ db: env.DB, env, community, params: new URLSearchParams(query), user });
}

test('anyone can use the command, and it shows the name argument', () => {
    expect(commands.clip.modOnly).toBe(false);
    expect(commands.clip.query).toBe('name=$(querystring)');
});

describe('replies', () => {
    test('no channel', async () => {
        const ctx = await setup({ channel: false });
        expect(await run(ctx)).toBe('This community has no Twitch channel yet. Ask a system owner to set it in Nightbot Extended.');
    });

    test('no account', async () => {
        const ctx = await setup({ connect: false });
        expect(await run(ctx)).toBe('No Twitch account is connected for clips. Ask a system owner to connect one in Nightbot Extended.');
    });

    test.each([
        ['TOKEN_ENCRYPTION_KEY', { TOKEN_ENCRYPTION_KEY: undefined }],
        ['TWITCH_CLIENT_ID', { TWITCH_CLIENT_ID: undefined }],
    ])('a missing %s is a setup problem', async (name, missing) => {
        const ctx = await setup();
        ctx.env = { ...ctx.env, ...missing };
        expect(await run(ctx)).toBe('Clips are not set up yet. Ask a system owner to finish the setup in Nightbot Extended.');
        expect((await getClipSettings(ctx.env.DB, 'main')).forbidden).toBe(false);
    });

    test('tokens that cannot be decrypted are a setup problem, and the account is not marked', async () => {
        const ctx = await setup();
        vi.spyOn(console, 'error').mockImplementation(() => {});
        await ctx.env.DB.prepare("UPDATE clip_account SET token_ciphertext = 'garbage'").run();
        expect(await run(ctx)).toBe('Clips are not set up yet. Ask a system owner to finish the setup in Nightbot Extended.');
        expect((await clipAccountRow(ctx.env.DB)).token_broken).toBe(0);
    });

    test('an account that needs to be connected again', async () => {
        const ctx = await setup();
        await ctx.env.DB.prepare("UPDATE clip_account SET token_broken = 1").run();
        expect(await run(ctx)).toBe('The Twitch account for clips needs to be connected again. Ask a system owner to do this in Nightbot Extended.');
    });

    test('created: replies with the link, stores the clip, and clears the forbidden mark of the community only', async () => {
        const ctx = await setup();
        await createCommunity(ctx.env.DB, 'other');
        await setClipForbidden(ctx.env.DB, 'main', '99');
        await setClipForbidden(ctx.env.DB, 'other', '99');
        network.use(twitchCreateClipHandler());
        expect(await run(ctx, { name: 'Lily is not a ninja' })).toBe(CLIP_REPLY);
        const [stored] = await listRecentClips(ctx.env.DB, 'main', Date.now());
        expect(stored).toMatchObject({
            clipId: 'AwkwardHelplessSalamander',
            editUrl: 'https://clips.twitch.tv/AwkwardHelplessSalamander/edit',
            title: 'Lily is not a ninja',
            requestedBy: 'Night Owl',
        });
        expect((await getClipSettings(ctx.env.DB, 'main')).forbidden).toBe(false);
        expect((await getClipSettings(ctx.env.DB, 'other')).forbidden).toBe(true);
    });

    test('403 sets the forbidden mark of the community only', async () => {
        const ctx = await setup();
        await createCommunity(ctx.env.DB, 'other');
        network.use(twitchCreateClipHandler({ status: 403, json: {} }));
        expect(await run(ctx)).toBe('The Twitch account for clips cannot make clips of this channel.');
        expect((await getClipSettings(ctx.env.DB, 'main')).forbidden).toBe(true);
        expect(await clipSettingsRow(ctx.env.DB, 'other')).toBeNull();
    });

    test('403 still replies, and logs the failure, when saving the problem fails', async () => {
        const ctx = await setup();
        const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
        const db = failingDb(ctx.env.DB, 'INSERT INTO clip_settings');
        network.use(twitchCreateClipHandler({ status: 403, json: {} }));
        const reply = await commands.clip.run({ db, env: ctx.env, community: ctx.community, params: new URLSearchParams(), user: USER });
        expect(reply).toBe('The Twitch account for clips cannot make clips of this channel.');
        expect(JSON.stringify(errors.mock.calls)).toContain('D1 is down');
    });

    test('404', async () => {
        const ctx = await setup();
        network.use(twitchCreateClipHandler({ status: 404, json: {} }));
        expect(await run(ctx)).toBe('The channel is not live, so there is nothing to clip.');
    });

    test('400 with a name', async () => {
        const ctx = await setup();
        network.use(twitchCreateClipHandler({ status: 400, json: {} }));
        expect(await run(ctx, { name: 'bad' })).toBe('Twitch did not accept that clip name. Try another one.');
    });

    test('400 without a name', async () => {
        const ctx = await setup();
        network.use(twitchCreateClipHandler({ status: 400, json: {} }));
        expect(await run(ctx, { name: '   ' })).toBe('Twitch could not make that clip.');
    });

    test('429', async () => {
        const ctx = await setup();
        network.use(twitchCreateClipHandler({ status: 429, json: {} }));
        expect(await run(ctx)).toBe('Twitch is busy. Try again in a moment.');
    });

    test('another status throws', async () => {
        const ctx = await setup();
        network.use(twitchCreateClipHandler({ status: 500, json: {} }));
        await expect(run(ctx)).rejects.toThrow('Twitch clip request failed with status 500.');
    });

    test.each([[202], [400], [403], [404], [429]])('a reply for status %i never has the typed name', async (status) => {
        const ctx = await setup();
        network.use(twitchCreateClipHandler(status === 202 ? {} : { status, json: { message: 'SENTINELNAME' } }));
        expect(await run(ctx, { name: 'SENTINELNAME' })).not.toContain('SENTINELNAME');
    });

    test('a clip that Twitch made is still replied with when saving it fails, and the failure is logged', async () => {
        const ctx = await setup();
        const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
        await setClipForbidden(ctx.env.DB, 'main', '99');
        const db = failingDb(ctx.env.DB, 'INSERT INTO clips');
        network.use(twitchCreateClipHandler());
        const reply = await commands.clip.run({ db, env: ctx.env, community: ctx.community, params: new URLSearchParams({ name: 'x' }), user: USER });
        expect(reply).toBe(CLIP_REPLY);
        expect(JSON.stringify(errors.mock.calls)).toContain('D1 is down');
        // The failed save does not stop the forbidden mark from being cleared.
        expect((await getClipSettings(ctx.env.DB, 'main')).forbidden).toBe(false);
    });
});

describe('the request to Twitch', () => {
    test('uses the community channel, the saved duration, and the normalised title cut to 100 code points', async () => {
        const ctx = await setup();
        await saveClipSettings(ctx.env.DB, 'main', { duration: '17', viewerTitles: true });
        const calls = [];
        network.use(twitchCreateClipHandler({}, calls));
        await run(ctx, { name: `  ${'\u{1F600}'.repeat(150)}\n x ` });
        const url = new URL(calls[0].url);
        expect(url.searchParams.get('broadcaster_id')).toBe('555');
        expect(url.searchParams.get('duration')).toBe('17');
        expect(Array.from(url.searchParams.get('title')).length).toBe(100);
        expect(calls[0].headers.get('Authorization')).toBe('Bearer the-access-token');
    });

    test('an empty name sends no title, and stores none', async () => {
        const ctx = await setup();
        const calls = [];
        network.use(twitchCreateClipHandler({}, calls));
        await run(ctx, {}, null);
        expect(new URL(calls[0].url).searchParams.has('title')).toBe(false);
        const [stored] = await listRecentClips(ctx.env.DB, 'main', Date.now());
        expect(stored.title).toBeNull();
        expect(stored.requestedBy).toBeNull();
    });

    test('with viewer titles off, the name is ignored: no title is sent or stored', async () => {
        const ctx = await setup();
        await saveClipSettings(ctx.env.DB, 'main', { duration: '30', viewerTitles: false });
        const calls = [];
        network.use(twitchCreateClipHandler({}, calls));
        expect(await run(ctx, { name: 'Lily is not a ninja' })).toBe(CLIP_REPLY);
        expect(new URL(calls[0].url).searchParams.has('title')).toBe(false);
        const [stored] = await listRecentClips(ctx.env.DB, 'main', Date.now());
        expect(stored.title).toBeNull();
    });

    test('a Nightbot channel header is never used: the channel comes from the community', async () => {
        const ctx = await setup();
        const calls = [];
        network.use(twitchCreateClipHandler({}, calls));
        await run(ctx, { name: 'x', broadcaster_id: '777', channel: '777' });
        expect(new URL(calls[0].url).searchParams.getAll('broadcaster_id')).toEqual(['555']);
    });

    test('refreshes the token first when it expires within 5 minutes', async () => {
        const ctx = await setup();
        await clearClipAccount(ctx.env.DB);
        await saveClipAccount(ctx.env, {
            twitchUserId: '99', displayName: 'Clipper', accessToken: 'old-a', refreshToken: 'old-r', expiresAt: Date.now() + 60 * 1000,
        });
        const calls = [];
        network.use(twitchTokenHandler({}), twitchCreateClipHandler({}, calls));
        await run(ctx);
        expect(calls[0].headers.get('Authorization')).toBe('Bearer twitch-access-token');
    });
});

describe('the account changes while a clip is made', () => {
    // Replaces the site's account with another one.
    async function replaceAccount(env) {
        await clearClipAccount(env.DB);
        await saveClipAccount(env, {
            twitchUserId: '77', displayName: 'Other', accessToken: 'other-a', refreshToken: 'other-r', expiresAt: Date.now() + 3600 * 1000,
        });
    }

    // The first request to Twitch runs `change` and then answers with `status`.
    function answerAfter(change, status) {
        return http.post(CLIPS_URL, async () => {
            await change();
            return HttpResponse.json({}, { status });
        });
    }

    test('a 403 does not mark the community when another account was connected during the request', async () => {
        const ctx = await setup();
        network.use(answerAfter(() => replaceAccount(ctx.env), 403));
        expect(await run(ctx)).toBe('The Twitch account for clips cannot make clips of this channel.');
        expect(await clipSettingsRow(ctx.env.DB, 'main')).toBeNull();
    });

    test('a clip is saved when another request refreshed the tokens of the account during the request', async () => {
        const ctx = await setup();
        network.use(http.post(CLIPS_URL, async () => {
            await ctx.env.DB.prepare("UPDATE clip_account SET token_ciphertext = 'refreshed-by-another-request'").run();
            return HttpResponse.json({ data: [{ id: 'abc', edit_url: 'https://clips.twitch.tv/abc/edit' }] }, { status: 202 });
        }));
        expect(await run(ctx)).toBe('Clip created: https://clips.twitch.tv/abc');
        expect((await listRecentClips(ctx.env.DB, 'main', Date.now())).map((clip) => clip.clipId)).toEqual(['abc']);
    });

    test('a clip made by an account that was replaced during the request is not saved', async () => {
        const ctx = await setup();
        network.use(http.post(CLIPS_URL, async () => {
            await replaceAccount(ctx.env);
            return HttpResponse.json({ data: [{ id: 'abc', edit_url: 'https://clips.twitch.tv/abc/edit' }] }, { status: 202 });
        }));
        expect(await run(ctx)).toBe('Clip created: https://clips.twitch.tv/abc');
        expect(await listRecentClips(ctx.env.DB, 'main', Date.now())).toEqual([]);
    });

    test('a clip made while the account is removed is replied with but not saved', async () => {
        const ctx = await setup();
        network.use(http.post(CLIPS_URL, async () => {
            await clearClipAccount(ctx.env.DB);
            return HttpResponse.json({ data: [{ id: 'abc', edit_url: 'https://clips.twitch.tv/abc/edit' }] }, { status: 202 });
        }));
        expect(await run(ctx)).toBe('Clip created: https://clips.twitch.tv/abc');
        expect(await listRecentClips(ctx.env.DB, 'main', Date.now())).toEqual([]);
    });

    test('a 401 followed by an account that was removed replies with no account, not connect again', async () => {
        const ctx = await setup();
        network.use(answerAfter(() => ctx.env.DB.batch([
            ctx.env.DB.prepare('DELETE FROM clips'),
            ctx.env.DB.prepare('DELETE FROM clip_account'),
        ]), 401));
        expect(await run(ctx)).toBe('No Twitch account is connected for clips. Ask a system owner to connect one in Nightbot Extended.');
    });

    test('a 401 followed by a second 401 does not mark an account that was connected meanwhile', async () => {
        const ctx = await setup();
        network.use(
            twitchTokenHandler({}),
            http.post(CLIPS_URL, async ({ request }) => {
                if (request.headers.get('Authorization') === 'Bearer twitch-access-token') {
                    await replaceAccount(ctx.env);
                }
                return HttpResponse.json({}, { status: 401 });
            })
        );
        expect(await run(ctx)).toBe('The Twitch account for clips needs to be connected again. Ask a system owner to do this in Nightbot Extended.');
        expect((await clipAccountRow(ctx.env.DB)).token_broken).toBe(0);
    });
});

describe('a 401', () => {
    test('refreshes once and tries again', async () => {
        const ctx = await setup();
        const calls = [];
        const tokenCalls = [];
        network.use(
            twitchTokenHandler({}, tokenCalls),
            http.post(CLIPS_URL, ({ request }) => {
                calls.push(request.headers.get('Authorization'));
                if (request.headers.get('Authorization') === 'Bearer the-access-token') {
                    return HttpResponse.json({}, { status: 401 });
                }
                return HttpResponse.json({ data: [{ id: 'abc', edit_url: 'https://clips.twitch.tv/abc/edit' }] }, { status: 202 });
            })
        );
        expect(await run(ctx)).toBe('Clip created: https://clips.twitch.tv/abc');
        expect(tokenCalls.length).toBe(1);
        expect(calls).toEqual(['Bearer the-access-token', 'Bearer twitch-access-token']);
    });

    test('a second 401 marks the account as broken and asks to connect again', async () => {
        const ctx = await setup();
        network.use(twitchTokenHandler({}), twitchCreateClipHandler({ status: 401, json: {} }));
        expect(await run(ctx)).toBe('The Twitch account for clips needs to be connected again. Ask a system owner to do this in Nightbot Extended.');
        expect((await clipAccountRow(ctx.env.DB)).token_broken).toBe(1);
    });

    test('a refresh that fails for another reason throws and does not mark the account', async () => {
        const ctx = await setup();
        network.use(
            twitchTokenHandler({ status: 400, json: { status: 400, message: 'invalid client secret' } }),
            twitchCreateClipHandler({ status: 401, json: {} })
        );
        await expect(run(ctx)).rejects.toThrow('Twitch token refresh failed with status 400.');
        expect((await clipAccountRow(ctx.env.DB)).token_broken).toBe(0);
    });

    test('a malformed token answer throws an error whose message has no token', async () => {
        const ctx = await setup();
        network.use(
            twitchTokenHandler({ json: { access_token: 'leaked-access', refresh_token: 'leaked-refresh', expires_in: 3600 } }),
            twitchCreateClipHandler({ status: 401, json: {} })
        );
        const error = await run(ctx).catch((thrown) => thrown);
        expect(error).toBeInstanceOf(Error);
        // The answer has no token_type.
        expect(error.message).toContain('token_type');
        expect(error.message).not.toMatch(/leaked-access|leaked-refresh|the-refresh-token/);
    });

    test('a rejected refresh marks the account as broken and asks to connect again', async () => {
        const ctx = await setup();
        network.use(
            twitchTokenHandler({ status: 400, json: { status: 400, message: 'Invalid refresh token' } }),
            twitchCreateClipHandler({ status: 401, json: {} })
        );
        expect(await run(ctx)).toBe('The Twitch account for clips needs to be connected again. Ask a system owner to do this in Nightbot Extended.');
        expect((await clipAccountRow(ctx.env.DB)).token_broken).toBe(1);
    });
});
