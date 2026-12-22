import { expect, test } from 'vitest';
import { expectFieldError, flashHtml, followRedirect, get, makePortalEnv, post, signIn } from '../../helpers/portal.js';
import { validUwuForm } from '../../helpers/uwu.js';
import { createCommunity, enableFeature } from '../../helpers/communities.js';
import { getUwuSettings, saveUwuSettings } from '../../../src/features/uwu/store.js';

const BASE = '/c/main/uwu';

async function setup({ on = true } = {}) {
    const env = makePortalEnv();
    await createCommunity(env.DB, 'main');
    await createCommunity(env.DB, 'other');
    if (on) {
        await enableFeature(env.DB, 'main', 'uwu');
    }
    const admin = await signIn(env, { name: 'Ada', roles: { main: 'admin' } });
    const editor = await signIn(env, { name: 'Edie', roles: { main: 'editor' } });
    const owner = await signIn(env, { name: 'Olly', owner: true });
    return { env, admin, editor, owner };
}

const typedForm = validUwuForm;

const hasForm = (body) => body.includes('action="/c/main/uwu/settings"');

test('an editor, an admin, and an owner get the form, with the defaults filled in', async () => {
    const { env, admin, editor, owner } = await setup();
    for (const who of [editor, admin, owner]) {
        const { response, body } = await get(env, BASE, { cookie: who.cookie });
        expect(response.status).toBe(200);
        expect(body).toContain('<h1>UwU</h1>');
        expect(hasForm(body)).toBe(true);
        expect(body).toContain('Chance of a face (%)');
        expect(body).toContain('Chance of an action when there is no face (%)');
        expect(body).toContain('Chance of UwU or OwO when there is no face or action (%)');
        expect(body).toContain('Fewest repeated punctuation marks');
        expect(body).toContain('One per line, as word=replacement.');
        expect(body).toContain('you=u');
        expect(body).toContain('Reset all settings to defaults');
        expect(body).toContain('This deletes the settings of this community.');
        expect(body).toContain('Use a whole number from 0 to 100.');
        expect(body).toContain('Use up to 100 lines. Each line can have up to 100 characters.');
    }
});

test('while the feature is off, the page is read-only for an admin and shows the values and the banner', async () => {
    const { env, admin } = await setup({ on: false });
    const { response, body } = await get(env, BASE, { cookie: admin.cookie });
    expect(response.status).toBe(200);
    expect(hasForm(body)).toBe(false);
    expect(body).not.toContain('Reset all settings');
    expect(body).toContain('Chance of a face (%): 25');
    expect(body).toContain('<li>you=u</li>');
    expect(body).toContain('class="banner"');
});

test('opening the page adds the default row', async () => {
    const { env, admin } = await setup();
    await get(env, BASE, { cookie: admin.cookie });
    const row = await env.DB.prepare('SELECT COUNT(*) AS total FROM uwu_settings').first();
    expect(row.total).toBe(1);
});

test('saving shows a success message and keeps the values', async () => {
    const { env, admin } = await setup();
    const posted = await post(env, `${BASE}/settings`, { cookie: admin.cookie, form: typedForm() });
    const followed = await followRedirect(env, admin.cookie, posted);
    expect(followed.location).toBe(BASE);
    expect(followed.body).toContain(flashHtml('success', 'The UwU settings are saved.'));
    const settings = await getUwuSettings(env.DB, 'main');
    expect(settings).toMatchObject({ faceChance: 10, maxPunctuation: 3, faces: [':3', '>:3'] });
    expect(followed.body).toContain('value="10"');
});

test('a refused save returns 400, keeps what was typed, and shows the errors', async () => {
    const { env, admin } = await setup();
    const { response, body } = await post(env, `${BASE}/settings`, {
        cookie: admin.cookie,
        form: typedForm({ faceChance: '500', keepWords: 'two words', faces: 'my <face>' }),
    });
    expect(response.status).toBe(400);
    expectFieldError(body, { inputId: 'uwu-faceChance', label: 'Chance of a face (%)', message: 'Use a whole number from 0 to 100.' });
    expect(body).toContain('<a href="#uwu-keepWords">Words to leave alone: Write one word on each line.</a>');
    expect(body).toContain('<p class="error" id="uwu-keepWords_error">Write one word on each line.</p>');
    expect(/<textarea [^>]*id="uwu-keepWords"[^>]*>/.exec(body)[0]).toContain('aria-invalid="true"');
    expect(body).toContain('value="500"');
    expect(body).toContain('>two words</textarea>');
    expect(body).toContain('my &lt;face&gt;');
    const settings = await getUwuSettings(env.DB, 'main');
    expect(settings.faceChance).toBe(25);
});

test('reset deletes the changes and shows a success message', async () => {
    const { env, admin } = await setup();
    await saveUwuSettings(env.DB, 'main', typedForm());
    const posted = await post(env, `${BASE}/reset`, { cookie: admin.cookie });
    const followed = await followRedirect(env, admin.cookie, posted);
    expect(followed.body).toContain(flashHtml('success', 'The UwU settings are back to the defaults.'));
    expect(followed.body).toContain('value="25"');
});

test('an editor can save and reset', async () => {
    const { env, editor } = await setup();
    const saved = await followRedirect(env, editor.cookie, await post(env, `${BASE}/settings`, { cookie: editor.cookie, form: typedForm() }));
    expect(saved.body).toContain(flashHtml('success', 'The UwU settings are saved.'));
    expect((await getUwuSettings(env.DB, 'main')).faceChance).toBe(10);
    const reset = await followRedirect(env, editor.cookie, await post(env, `${BASE}/reset`, { cookie: editor.cookie }));
    expect(reset.body).toContain(flashHtml('success', 'The UwU settings are back to the defaults.'));
    expect((await getUwuSettings(env.DB, 'main')).faceChance).toBe(25);
});

test('save and reset are 404 while the feature is off', async () => {
    const { env, admin } = await setup({ on: false });
    for (const [path, form] of [['/settings', typedForm()], ['/reset', {}]]) {
        expect((await post(env, `${BASE}${path}`, { cookie: admin.cookie, form })).response.status).toBe(404);
    }
});

test('a user outside the community gets 404', async () => {
    const { env } = await setup();
    const other = await signIn(env, { roles: { other: 'admin' } });
    expect((await get(env, BASE, { cookie: other.cookie })).response.status).toBe(404);
    for (const [path, form] of [['/settings', typedForm({ faceChance: '77' })], ['/reset', {}]]) {
        expect((await post(env, `${BASE}${path}`, { cookie: other.cookie, form })).response.status).toBe(404);
    }
    expect((await getUwuSettings(env.DB, 'main')).faceChance).toBe(25);
});
