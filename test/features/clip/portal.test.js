import { describe, expect, test, vi } from 'vitest';
import { http, HttpResponse } from 'msw';
import { network } from '../../network.js';
import { expectFieldError, flashHtml, followRedirect, get, inputTag, makePortalEnv, post, signIn } from '../../helpers/portal.js';
import { clipAccountRow } from '../../helpers/clip.js';
import { createCommunity, enableFeature } from '../../helpers/communities.js';
import { CLIPS_URL, twitchGetClipsHandler } from '../../helpers/provider-api.js';
import { getClipSettings, recordClip, saveClipAccount, saveClipSettings, setClipForbidden, setClipTokenBroken } from '../../../src/features/clip/store.js';

const BASE = '/c/main/clip';
const LENGTH_FIELD = { inputId: 'clip-length', label: 'Clip length in seconds (5 to 60)' };

async function setup({ connect = true, channel = true, env: overrides } = {}) {
    const env = makePortalEnv(overrides);
    await createCommunity(env.DB, 'main');
    await createCommunity(env.DB, 'other');
    await enableFeature(env.DB, 'main', 'clip');
    if (channel) {
        await env.DB.prepare("UPDATE communities SET twitch_channel_id = '555', twitch_channel_name = 'Chan' WHERE id = 'main'").run();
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
    const admin = await signIn(env, { name: 'Ada', roles: { main: 'admin' } });
    const editor = await signIn(env, { name: 'Edie', roles: { main: 'editor' } });
    const owner = await signIn(env, { name: 'Olly', owner: true });
    return { env, admin, editor, owner };
}

function quietErrors() {
    return vi.spyOn(console, 'error').mockImplementation(() => {});
}

async function markBroken(env) {
    await setClipTokenBroken(env.DB, (await clipAccountRow(env.DB)).token_ciphertext);
}

const twitchClip = (overrides = {}) => ({
    id: 'ClipOne',
    url: 'https://clips.twitch.tv/ClipOne',
    thumbnail_url: 'https://static-cdn.jtvnw.net/twitch-clips-thumbnails-prod/ClipOne/preview.jpg',
    title: 'Twitch title',
    video_id: '1234567',
    vod_offset: 3725,
    creator_name: 'Clipper',
    created_at: '2026-12-18T01:00:00Z',
    duration: 30,
    ...overrides,
});

function mockClips(clips, calls = []) {
    network.use(twitchGetClipsHandler({ json: { data: clips } }, calls));
    return calls;
}

// Saves a clip for the account that is connected now.
async function addClip(env, clipId, extra = {}) {
    await recordClip(env.DB, 'main', {
        twitchUserId: '99',
        clipId,
        editUrl: `https://clips.twitch.tv/${clipId}/edit`,
        title: 'Stored title',
        requestedBy: 'Viewer',
        ...extra,
    });
}

describe('access', () => {
    test('admin, editor, and owner can open the page', async () => {
        const { env, admin, editor, owner } = await setup();
        for (const who of [admin, editor, owner]) {
            const { response, body } = await get(env, BASE, { cookie: who.cookie });
            expect(response.status).toBe(200);
            expect(body).toContain('<h1>Clips</h1>');
        }
    });

    test('a user outside the community gets 404, and a signed-out visitor is sent home', async () => {
        const { env } = await setup();
        const other = await signIn(env, { roles: { other: 'admin' } });
        expect((await get(env, BASE, { cookie: other.cookie })).response.status).toBe(404);
        const out = await get(env, BASE);
        expect(out.response.status).toBe(303);
        expect(out.response.headers.get('Location')).toBe('/');
    });

    test('editors get 403 on the settings action', async () => {
        const { env, editor } = await setup();
        expect((await post(env, `${BASE}/settings`, { cookie: editor.cookie, form: { duration: '20' } })).response.status).toBe(403);
        expect((await getClipSettings(env.DB, 'main')).duration).toBe(30);
    });

    test('the community page has no connect or remove routes', async () => {
        const { env, owner } = await setup({ connect: false });
        for (const path of ['/connect', '/connect-and-login']) {
            expect((await get(env, `${BASE}${path}`, { cookie: owner.cookie, headers: { 'Sec-Fetch-Site': 'same-origin' } })).response.status, path).toBe(404);
        }
        expect((await post(env, `${BASE}/remove`, { cookie: owner.cookie })).response.status).toBe(404);
        expect(await clipAccountRow(env.DB)).toBeNull();
    });
});

describe('the page', () => {
    test('shows the breadcrumbs, help links, channel, account, and length', async () => {
        const { env, editor } = await setup();
        const { body } = await get(env, BASE, { cookie: editor.cookie });
        expect(body).toContain('aria-label="Breadcrumb"');
        expect(body).toContain('href="/c/main/features/clip/setup"');
        expect(body).toContain('Clips are made from the Twitch channel <strong>Chan</strong>.');
        expect(body).toContain('Clips are made by the Twitch account <strong>Clipper</strong>.');
        expect(body).toContain('Clips are 30 seconds long.');
        expect(body).toContain('Viewers can set the clip title.');
        expect(body).not.toContain('Connect with Twitch');
        expect(body).not.toContain('Remove account');
        expect(body).not.toContain('name="duration"');
    });

    test('with no channel, an owner gets a link to the tab and an admin does not', async () => {
        const { env, admin, owner } = await setup({ channel: false });
        const forOwner = await get(env, BASE, { cookie: owner.cookie });
        expect(forOwner.body).toContain('No Twitch channel is set. A system owner must set it on the <a href="/c/main/channel">Twitch channel tab</a>.');
        const forAdmin = await get(env, BASE, { cookie: admin.cookie });
        expect(forAdmin.body).toContain('No Twitch channel is set.');
        expect(forAdmin.body).not.toContain('href="/c/main/channel"');
    });

    test('with no account, an owner gets a link to the Clips account page, and others are told to ask a system owner', async () => {
        const { env, editor, admin, owner } = await setup({ connect: false });
        for (const who of [editor, admin]) {
            const { body } = await get(env, BASE, { cookie: who.cookie });
            expect(body).toContain('No Twitch account is connected for clips. A system owner must connect one.');
            expect(body).not.toContain('Recent clips');
            expect(body).not.toContain('href="/clip-account"');
        }
        const forOwner = await get(env, BASE, { cookie: owner.cookie });
        expect(forOwner.body).toContain('No Twitch account is connected for clips. Connect one on the <a href="/clip-account">Clips account page</a>.');
        expect(forOwner.body).not.toContain('Recent clips');
    });

    test('with an account, only an owner gets a link to the Clips account page, and nobody gets account buttons', async () => {
        const { env, editor, admin, owner } = await setup();
        for (const who of [editor, admin]) {
            const { body } = await get(env, BASE, { cookie: who.cookie });
            expect(body).not.toContain('href="/clip-account"');
            expect(body).not.toContain('Remove');
            expect(body).not.toContain('Connect');
        }
        const forOwner = await get(env, BASE, { cookie: owner.cookie });
        expect(forOwner.body).toContain('<a href="/clip-account">Clips account page</a>');
        expect(forOwner.body).not.toContain('Remove account');
    });

    test('shows the clip account of the site in every community', async () => {
        const { env, owner } = await setup();
        await enableFeature(env.DB, 'other', 'clip');
        const { body } = await get(env, '/c/other/clip', { cookie: owner.cookie });
        expect(body).toContain('Clips are made by the Twitch account <strong>Clipper</strong>.');
    });

    test('the length input shows the range', async () => {
        const { env, admin } = await setup();
        expect((await get(env, BASE, { cookie: admin.cookie })).body).toContain('Clip length in seconds (5 to 60)');
    });

    test('shows no banner without a problem', async () => {
        const { env, editor } = await setup();
        expect((await get(env, BASE, { cookie: editor.cookie })).body).not.toContain('class="banner"');
    });

    test('a broken account shows a banner: owners get the link, everyone else is told to ask a system owner', async () => {
        const { env, editor, admin, owner } = await setup();
        await markBroken(env);
        for (const who of [editor, admin]) {
            const { body } = await get(env, BASE, { cookie: who.cookie });
            expect(body).toContain('<p class="banner">The Twitch account for clips must be connected again. Until then, !clip does not work. Ask a system owner to connect it again.</p>');
        }
        const forOwner = await get(env, BASE, { cookie: owner.cookie });
        expect(forOwner.body).toContain('Until then, !clip does not work. Remove it, then connect it again, on the <a href="/clip-account">Clips account page</a>.</p>');
    });

    test('the broken banner shows in every community', async () => {
        const { env, owner } = await setup();
        await markBroken(env);
        await enableFeature(env.DB, 'other', 'clip');
        expect((await get(env, '/c/other/clip', { cookie: owner.cookie })).body).toContain('must be connected again');
    });

    test('a forbidden mark shows a banner in that community only, with no advice to remove the account', async () => {
        const { env, editor, owner } = await setup();
        await setClipForbidden(env.DB, 'main', '99');
        await enableFeature(env.DB, 'other', 'clip');
        for (const who of [editor, owner]) {
            const { body } = await get(env, BASE, { cookie: who.cookie });
            expect(body).toContain('<p class="banner">Twitch refused the last clip of this channel.');
            expect(body).toContain('banned or timed out in the channel.');
            expect(body).toContain('Check the channel&#39;s clip settings on Twitch and the account&#39;s status in the channel.</p>');
            expect(body).not.toContain('remove the account');
        }
        expect((await get(env, '/c/other/clip', { cookie: owner.cookie })).body).not.toContain('class="banner"');
    });
});

describe('while Clips is off', () => {
    async function turnOff(env) {
        await env.DB.prepare('DELETE FROM community_features').run();
    }

    test('the page opens, says Clips is off, and hides the length input', async () => {
        const { env, admin } = await setup();
        await turnOff(env);
        const { response, body } = await get(env, BASE, { cookie: admin.cookie });
        expect(response.status).toBe(200);
        expect(body).toContain('Clips is off for this community');
        expect(body).not.toContain('still remove');
        expect(body).not.toContain('name="duration"');
        expect(body).toContain('Clips are 30 seconds long.');
        expect(body).toContain('Viewers can set the clip title.');
        expect(body).not.toContain('type="checkbox"');
    });

    test('while viewer titles are off, the read-only page says so', async () => {
        const { env, admin } = await setup();
        await saveClipSettings(env.DB, 'main', { duration: '30', viewerTitles: false });
        await turnOff(env);
        expect((await get(env, BASE, { cookie: admin.cookie })).body).toContain('Viewers cannot set the clip title.');
    });

    test('an editor sees the banner and no forms', async () => {
        const { env, editor } = await setup();
        await turnOff(env);
        const { response, body } = await get(env, BASE, { cookie: editor.cookie });
        expect(response.status).toBe(200);
        expect(body).toContain('Clips is off for this community');
        expect(body).not.toContain('<form hx-disabled-elt="find button" method="post" action="/c/main/clip');
        expect(body).not.toContain('name="duration"');
    });

    test('the clip table keeps the Edit on Twitch link and the note, and has no Edit column', async () => {
        const { env, admin } = await setup();
        await addClip(env, 'ClipOne');
        await turnOff(env);
        mockClips([twitchClip()]);
        const { body } = await get(env, BASE, { cookie: admin.cookie });
        expect(body).toContain('Recent clips');
        expect(body).toContain('<a href="https://clips.twitch.tv/ClipOne/edit">Edit on Twitch<span class="visually-hidden"> clip Twitch title</span></a>');
        expect(body.match(/Edit on Twitch/g)).toHaveLength(1);
        expect(body).not.toContain('<th>Edit</th>');
        expect(body).not.toContain('>Watch<');
        expect(body).toContain('Only the channel owner');
        expect(body.indexOf('Only the channel owner')).toBeLessThan(body.indexOf('<table'));
    });

    test('settings is refused with 404', async () => {
        const { env, admin } = await setup({ connect: false });
        await turnOff(env);
        expect((await post(env, `${BASE}/settings`, { cookie: admin.cookie, form: { duration: '20' } })).response.status).toBe(404);
        expect((await getClipSettings(env.DB, 'main')).duration).toBe(30);
    });

    test('another path under the feature is a 404', async () => {
        const { env, admin } = await setup();
        await turnOff(env);
        expect((await get(env, `${BASE}/other`, { cookie: admin.cookie })).response.status).toBe(404);
    });
});

describe('clip settings', () => {
    test('an admin sees the input with its limits and the saved value', async () => {
        const { env, admin } = await setup();
        await saveClipSettings(env.DB, 'main', { duration: '45', viewerTitles: true });
        const { body } = await get(env, BASE, { cookie: admin.cookie });
        const input = inputTag(body, 'clip-length');
        expect(input).toContain('type="number"');
        expect(input).toContain('min="5"');
        expect(input).toContain('max="60"');
        expect(input).toContain('step="1"');
        expect(input).toContain('value="45"');
    });

    test('the viewer titles checkbox is checked by default, and unchecked once the setting is off', async () => {
        const { env, admin } = await setup();
        const checkbox = (body) => body.match(/<input[^>]*name="viewerTitles"[^>]*>/)[0];
        const on = await get(env, BASE, { cookie: admin.cookie });
        expect(checkbox(on.body)).toContain('type="checkbox"');
        expect(checkbox(on.body)).toContain('checked');
        expect(on.body).toContain('Let viewers set the clip title');
        expect(on.body).toContain('Twitch checks titles with AutoMod.');
        await saveClipSettings(env.DB, 'main', { duration: '30', viewerTitles: false });
        const off = await get(env, BASE, { cookie: admin.cookie });
        expect(checkbox(off.body)).not.toContain('checked');
    });

    test('saving with the checkbox missing turns viewer titles off, and saving with it turns them on', async () => {
        const { env, owner } = await setup();
        const off = await post(env, `${BASE}/settings`, { cookie: owner.cookie, form: { duration: '20' } });
        const followedOff = await followRedirect(env, owner.cookie, off);
        expect(followedOff.body).toContain(flashHtml('success', 'Clips are now 20 seconds long. Viewers cannot set the clip title.'));
        expect(await getClipSettings(env.DB, 'main')).toMatchObject({ duration: 20, viewerTitles: false });
        const on = await post(env, `${BASE}/settings`, { cookie: owner.cookie, form: { duration: '20', viewerTitles: 'on' } });
        const followedOn = await followRedirect(env, owner.cookie, on);
        expect(followedOn.body).toContain(flashHtml('success', 'Clips are now 20 seconds long. Viewers can set the clip title.'));
        expect((await getClipSettings(env.DB, 'main')).viewerTitles).toBe(true);
    });

    test('saves a valid length and shows a message', async () => {
        const { env, owner } = await setup();
        const posted = await post(env, `${BASE}/settings`, { cookie: owner.cookie, form: { duration: '20', viewerTitles: 'on' } });
        const followed = await followRedirect(env, owner.cookie, posted);
        expect(followed.location).toBe(BASE);
        expect(followed.body).toContain(flashHtml('success', 'Clips are now 20 seconds long. Viewers can set the clip title.'));
        expect((await getClipSettings(env.DB, 'main')).duration).toBe(20);
    });

    test('a length that is not allowed shows the field error, keeps the input, and saves nothing', async () => {
        const { env, admin } = await setup();
        for (const typed of ['4', '61', 'abc', '']) {
            const { response, body } = await post(env, `${BASE}/settings`, { cookie: admin.cookie, form: { duration: typed } });
            expect(response.status, typed).toBe(400);
            expectFieldError(body, { ...LENGTH_FIELD, message: 'The clip length must be a whole number from 5 to 60 seconds.' });
            expect(inputTag(body, 'clip-length'), typed).toContain(`value="${typed}"`);
            expect(body.match(/<input[^>]*name="viewerTitles"[^>]*>/)[0]).not.toContain('checked');
        }
        expect(await getClipSettings(env.DB, 'main')).toMatchObject({ duration: 30, viewerTitles: true });
    });
});

describe('recent clips', () => {
    test('with no clips, says so and does not call Twitch', async () => {
        const { env, editor } = await setup();
        const calls = mockClips([]);
        const { body } = await get(env, BASE, { cookie: editor.cookie });
        expect(body).toContain('No clips in the last 24 hours.');
        expect(calls).toHaveLength(0);
    });

    test('lists the clips with one Twitch request, and drops clips that Twitch no longer has', async () => {
        const { env, editor } = await setup();
        await addClip(env, 'ClipOne');
        await addClip(env, 'Gone');
        const calls = mockClips([twitchClip()]);
        const { body } = await get(env, BASE, { cookie: editor.cookie });
        expect(calls).toHaveLength(1);
        expect(new URL(calls[0].url).searchParams.getAll('id').sort()).toEqual(['ClipOne', 'Gone']);
        expect(calls[0].headers.get('authorization')).toBe('Bearer the-access-token');
        expect(body).toContain('Twitch title');
        expect(body).toContain('Viewer');
        expect(body).toContain('<img src="https://static-cdn.jtvnw.net/twitch-clips-thumbnails-prod/ClipOne/preview.jpg" alt=""');
        expect(body).toContain('href="https://clips.twitch.tv/ClipOne/edit"');
        expect(body).toContain('href="https://www.twitch.tv/videos/1234567?t=1h2m5s"');
        expect(body).toContain('Past broadcast');
        expect(body).not.toContain('Gone');
    });

    test('uses the stored title, then "(no name)", when Twitch has no title', async () => {
        const { env, editor } = await setup();
        await addClip(env, 'ClipOne');
        await addClip(env, 'ClipTwo', { title: null });
        mockClips([twitchClip({ title: null }), twitchClip({ id: 'ClipTwo', title: '' })]);
        const { body } = await get(env, BASE, { cookie: editor.cookie });
        expect(body).toContain('Stored title');
        expect(body).toContain('(no name)');
    });

    test('shows no thumbnail or past broadcast link when Twitch gives no URL from an expected host', async () => {
        const { env, editor } = await setup();
        await addClip(env, 'ClipOne');
        mockClips([twitchClip({
            thumbnail_url: 'http://static-cdn.jtvnw.net/x.jpg',
            video_id: '12ab',
        })]);
        const { body } = await get(env, BASE, { cookie: editor.cookie });
        expect(body).toContain('Twitch title');
        expect(body).not.toContain('http://');
        expect(body).not.toContain('<img');
        expect(body).not.toMatch(/<a href="[^"]*">Past broadcast/);
    });

    test('puts a dot between the clip link and Past broadcast that screen readers skip', async () => {
        const { env, editor } = await setup();
        await addClip(env, 'ClipOne');
        mockClips([twitchClip()]);
        const { body } = await get(env, BASE, { cookie: editor.cookie });
        expect(body).toMatch(/>Edit on Twitch<span class="visually-hidden"> clip Twitch title<\/span><\/a><span aria-hidden="true"> · <\/span><a href="https:\/\/www\.twitch\.tv\/videos\/1234567\?t=1h2m5s">Past broadcast/);
    });

    test('the table is named by the Recent clips heading', async () => {
        const { env, editor } = await setup();
        await addClip(env, 'ClipOne');
        mockClips([twitchClip()]);
        const { body } = await get(env, BASE, { cookie: editor.cookie });
        expect(body).toContain('<h2 id="recent-clips">Recent clips</h2>');
        expect(body).toContain('<table aria-labelledby="recent-clips">');
    });

    test('when no clip is left after Twitch answers, says there are no clips', async () => {
        const { env, editor } = await setup();
        await addClip(env, 'Gone');
        mockClips([]);
        const { body } = await get(env, BASE, { cookie: editor.cookie });
        expect(body).toContain('<p>No clips in the last 24 hours.</p>');
        expect(body).not.toContain('<table');
    });

    test('everyone who can open the page sees one plain Edit on Twitch link to the clip, with no Twitch login needed', async () => {
        const { env, editor, admin, owner } = await setup();
        await addClip(env, 'ClipOne');
        mockClips([twitchClip()]);
        for (const who of [editor, admin, owner]) {
            const { body } = await get(env, BASE, { cookie: who.cookie });
            expect(body).not.toContain('<th>Edit</th>');
            expect(body.match(/Edit on Twitch/g)).toHaveLength(1);
            expect(body).toContain('<a href="https://clips.twitch.tv/ClipOne/edit">Edit on Twitch<span class="visually-hidden"> clip Twitch title</span></a>');
        }
    });

    test('a row with no stored edit link shows no clip link', async () => {
        const { env, editor } = await setup();
        await addClip(env, 'ClipOne', { editUrl: null });
        mockClips([twitchClip()]);
        const { body } = await get(env, BASE, { cookie: editor.cookie });
        expect(body).toContain('Twitch title');
        expect(body).not.toContain('Edit on Twitch');
        expect(body).toMatch(/<td class="actions"><a href="https:\/\/www\.twitch\.tv\/videos\/1234567\?t=1h2m5s">Past broadcast/);
    });

    test('shows who can change a clip on Twitch above the list', async () => {
        const { env, editor } = await setup();
        await addClip(env, 'ClipOne');
        mockClips([twitchClip()]);
        const { body } = await get(env, BASE, { cookie: editor.cookie });
        expect(body).toContain('<p class="muted">Only the channel owner, its Twitch editors, and the account that made a clip can change it on Twitch.</p>');
        expect(body.indexOf('Only the channel owner')).toBeLessThan(body.indexOf('<table'));
    });

    test('shows no edit text when there is no clip list', async () => {
        const { env, editor } = await setup();
        const { body } = await get(env, BASE, { cookie: editor.cookie });
        expect(body).not.toContain('Only the channel owner');
    });

    test('lists only the clips of this community, and does not show a clip older than 24 hours', async () => {
        const { env, editor } = await setup();
        await addClip(env, 'ClipOne');
        await addClip(env, 'OldClip');
        await env.DB.prepare("UPDATE clips SET created_at = datetime('now', '-25 hours') WHERE clip_id = 'OldClip'").run();
        await env.DB.prepare("INSERT INTO clips (community_id, clip_id) VALUES ('other', 'Theirs')").run();
        const calls = mockClips([twitchClip(), twitchClip({ id: 'OldClip' }), twitchClip({ id: 'Theirs' })]);
        const { body } = await get(env, BASE, { cookie: editor.cookie });
        expect(new URL(calls[0].url).searchParams.getAll('id')).toEqual(['ClipOne']);
        expect(body).toContain('href="https://clips.twitch.tv/ClipOne/edit"');
        expect(body).not.toContain('OldClip');
        expect(body).not.toContain('Theirs');
    });

    test('asks Twitch about the 100 newest clips only, in one request', async () => {
        const { env, editor } = await setup();
        // Clip0 is the newest. Clip100 is the oldest.
        const statements = [];
        for (let index = 0; index <= 100; index++) {
            statements.push(
                env.DB
                    .prepare("INSERT INTO clips (community_id, clip_id, created_at) VALUES ('main', ?, datetime('now', ?))")
                    .bind(`Clip${index}`, `-${index + 1} minutes`)
            );
        }
        await env.DB.batch(statements);
        const calls = mockClips([]);
        await get(env, BASE, { cookie: editor.cookie });
        expect(calls).toHaveLength(1);
        const ids = new URL(calls[0].url).searchParams.getAll('id');
        expect(ids).toHaveLength(100);
        expect(ids[0]).toBe('Clip0');
        expect(ids).not.toContain('Clip100');
    });

    test('escapes the stored title, the requester, and the Twitch title', async () => {
        const { env, editor } = await setup();
        const attack = '<script>alert(1)</script>';
        await addClip(env, 'ClipOne', { title: attack, requestedBy: attack });
        await addClip(env, 'ClipTwo', { title: attack, requestedBy: attack });
        mockClips([twitchClip({ title: attack }), twitchClip({ id: 'ClipTwo', title: null })]);
        const { body } = await get(env, BASE, { cookie: editor.cookie });
        expect(body).not.toContain('<script>alert');
        expect(body).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    });

    test('a Twitch failure shows a message and the rest of the page still works', async () => {
        const { env, editor } = await setup();
        quietErrors();
        await addClip(env, 'ClipOne');
        network.use(http.get(CLIPS_URL, () => HttpResponse.json({}, { status: 500 })));
        const { response, body } = await get(env, BASE, { cookie: editor.cookie });
        expect(response.status).toBe(200);
        expect(body).toContain('Twitch did not answer, so the clip list is not shown.');
        expect(body).toContain('Clips are made by the Twitch account');
    });

    test('a broken account says so, and makes no request', async () => {
        const { env, editor } = await setup();
        await addClip(env, 'ClipOne');
        await markBroken(env);
        const calls = mockClips([twitchClip()]);
        const { body } = await get(env, BASE, { cookie: editor.cookie });
        expect(body).toContain('<p>The Twitch account must be connected again, so the clip list is not shown.</p>');
        expect(body).not.toContain('Twitch did not answer');
        expect(calls).toHaveLength(0);
    });

    test('a missing setup says so, and makes no request', async () => {
        const { env, editor } = await setup();
        await addClip(env, 'ClipOne');
        const calls = mockClips([twitchClip()]);
        const { body } = await get({ ...env, TOKEN_ENCRYPTION_KEY: undefined }, BASE, { cookie: editor.cookie });
        expect(body).toContain('The setup is not finished, so the clip list is not shown.');
        expect(calls).toHaveLength(0);
    });

    test('tokens that cannot be decrypted say the setup is not finished, and do not mark the account', async () => {
        const { env, editor } = await setup();
        quietErrors();
        await addClip(env, 'ClipOne');
        await env.DB.prepare("UPDATE clip_account SET token_ciphertext = 'garbage'").run();
        const { body } = await get(env, BASE, { cookie: editor.cookie });
        expect(body).toContain('The setup is not finished, so the clip list is not shown.');
        expect((await clipAccountRow(env.DB)).token_broken).toBe(0);
    });
});
