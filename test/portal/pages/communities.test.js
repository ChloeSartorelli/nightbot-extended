import { describe, expect, test } from 'vitest';
import { count, expectFieldError, flashHtml, followRedirect, get, inputTag, makePortalEnv, post, signIn } from '../../helpers/portal.js';
import { createCommunity, secretFrom, secretHash } from '../../helpers/communities.js';
import { network } from '../../network.js';
import { twitchRevokeHandler } from '../../helpers/provider-api.js';
import { saveClipAccount } from '../../../src/features/clip/store.js';

async function ownerEnv() {
    const env = makePortalEnv();
    const owner = await signIn(env, { owner: true });
    return { env, cookie: owner.cookie };
}

const communityName = (env, id) => env.DB.prepare('SELECT name FROM communities WHERE id = ?').bind(id).first('name');

// The routes check the permission before they do anything.
describe('a non-owner', () => {
    test('cannot open the list', async () => {
        const env = makePortalEnv();
        const admin = await signIn(env, {});
        expect((await get(env, '/communities', { cookie: admin.cookie })).response.status).toBe(403);
    });

    test.each([
        ['/communities/create', { name: 'New' }],
        ['/communities/a/rename', { name: 'Hacked' }],
        ['/communities/a/delete', { confirm: 'Name of a' }],
    ])('cannot post to %s', async (path, form) => {
        const env = makePortalEnv();
        await createCommunity(env.DB, 'a');
        const admin = await signIn(env, { roles: { a: 'admin' } });
        const hashBefore = await secretHash(env.DB, 'a');
        expect((await post(env, path, { cookie: admin.cookie, form })).response.status).toBe(403);
        expect(await count(env, 'communities')).toBe(1);
        expect(await communityName(env, 'a')).toBe('Name of a');
        expect(await secretHash(env.DB, 'a')).toBe(hashBefore);
    });
});

test('the list shows each community with the name escaped', async () => {
    const { env, cookie } = await ownerEnv();
    await env.DB.prepare("INSERT INTO communities (id, name, secret_hash) VALUES ('x', '<img src=x onerror=alert(1)>', 'h')").run();
    const { response, body } = await get(env, '/communities', { cookie });
    expect(response.status).toBe(200);
    expect(body).not.toContain('<img src=x');
    expect(body).toContain('&lt;img src=x');
});

test('the create form asks only for a name', async () => {
    const { env, cookie } = await ownerEnv();
    await createCommunity(env.DB, 'x');
    const { body } = await get(env, '/communities', { cookie });
    expect(body).not.toContain('create-id');
    expect(body).not.toContain('name="id"');
    expect(inputTag(body, 'create-name')).toContain('name="name"');
});

test('a row has a Delete button that opens a dialog with invoker commands, and no inline confirm input', async () => {
    const { env, cookie } = await ownerEnv();
    await createCommunity(env.DB, 'x');
    const { body } = await get(env, '/communities', { cookie });
    const opener = /<button [^>]*commandfor="delete-dialog-x"[^>]*>/.exec(body)?.[0] ?? '';
    expect(opener).toContain('command="show-modal"');
    expect(opener).toContain('type="button"');
    expect(body).toContain('Delete<span class="visually-hidden"> Name of x</span></button>');
    const dialog = /<dialog id="delete-dialog-x"[^>]*>/.exec(body)?.[0] ?? '';
    expect(dialog).toContain('data-confirm-name="Name of x"');
    expect(dialog).toContain('aria-labelledby="delete-dialog-x_title"');
    expect(dialog).toContain('aria-describedby="delete-dialog-x_text"');
    expect(dialog).not.toContain('data-open');
    expect(body).toContain('<h2 id="delete-dialog-x_title">Delete Name of x</h2>');
    expect(body).toContain('id="delete-dialog-x_text"');
    expect(body).toContain('It cannot be undone.');
    expect(body).toContain('Type <code>Name of x</code> to confirm');
    expect(body).toContain('action="/communities/x/delete"');
    expect(inputTag(body, 'confirm-x')).toContain('name="confirm"');
    expect(body).toContain('>Delete community</button>');
    expect(/<button [^>]*commandfor="delete-dialog-x"[^>]*command="close"[^>]*>Cancel/.test(body)).toBe(true);
});

test('dialog ids stay unique when one community id starts with another', async () => {
    const { env, cookie } = await ownerEnv();
    await createCommunity(env.DB, 'x');
    await createCommunity(env.DB, 'x-title');
    const { body } = await get(env, '/communities', { cookie });
    const ids = [...body.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]);
    expect(ids).toContain('delete-dialog-x_title');
    expect(ids).toContain('delete-dialog-x-title');
    expect(new Set(ids).size).toBe(ids.length);
});

test('creating a community shows the Nightbot command with its secret, once', async () => {
    const { env, cookie } = await ownerEnv();
    const { response, body } = await post(env, '/communities/create', { cookie, form: { name: 'My Channel' } });
    expect(response.status).toBe(200);
    const secret = secretFrom(body);
    expect(secret).not.toBe(null);
    expect(body).toContain(`$(urlfetch https://bot.example.com/${secret}/run?$(query))`);
    expect(body).toContain('Community &quot;My Channel&quot; created');
    expect(await count(env, 'communities')).toBe(1);
    expect(await communityName(env, 'my-channel')).toBe('My Channel');
    expect(secretFrom((await get(env, '/communities', { cookie })).body)).toBe(null);
});

test('creating two communities with names that make the same slug gives them different IDs', async () => {
    const { env, cookie } = await ownerEnv();
    await post(env, '/communities/create', { cookie, form: { name: 'A!' } });
    const { response, body } = await post(env, '/communities/create', { cookie, form: { name: 'A?' } });
    expect(response.status).toBe(200);
    expect(await communityName(env, 'a')).toBe('A!');
    expect(await communityName(env, 'a-2')).toBe('A?');
    expect(body).toContain('<span class="muted">a-2</span>');
});

test('creating a community with a name that is taken shows the error next to the name', async () => {
    const { env, cookie } = await ownerEnv();
    await post(env, '/communities/create', { cookie, form: { name: 'Kiwi' } });
    const { response, body } = await post(env, '/communities/create', { cookie, form: { name: 'kiwi' } });
    expect(response.status).toBe(400);
    expectFieldError(body, { inputId: 'create-name', label: 'Name', message: 'A community with that name already exists.' });
    expect(inputTag(body, 'create-name')).toContain('value="kiwi"');
    expect(await count(env, 'communities')).toBe(1);
});

test('creating a community with a bad name shows the error next to the name', async () => {
    const { env, cookie } = await ownerEnv();
    const { response, body } = await post(env, '/communities/create', { cookie, form: { name: '  ' } });
    expect(response.status).toBe(400);
    expectFieldError(body, { inputId: 'create-name', label: 'Name', message: 'The name must be 1 to 100 characters.' });
    expect(inputTag(body, 'create-name')).toContain('value="  "');
    expect(await count(env, 'communities')).toBe(0);
});

test('the list page has no error markup when there is no error', async () => {
    const { env, cookie } = await ownerEnv();
    await createCommunity(env.DB, 'main');
    const { body } = await get(env, '/communities', { cookie });
    expect(body).not.toContain('form-error');
    expect(body).not.toContain('aria-invalid');
    expect(inputTag(body, 'create-name')).not.toContain('aria-describedby');
});

describe('renaming', () => {
    test('changes the name and goes back', async () => {
        const { env, cookie } = await ownerEnv();
        await createCommunity(env.DB, 'main');
        const { response } = await post(env, '/communities/main/rename', { cookie, form: { name: 'New name' } });
        expect(response.status).toBe(303);
        expect(await communityName(env, 'main')).toBe('New name');
    });

    test('with a blank name shows the error next to that community\'s name field', async () => {
        const { env, cookie } = await ownerEnv();
        await createCommunity(env.DB, 'main');
        await createCommunity(env.DB, 'other');
        const { response, body } = await post(env, '/communities/main/rename', { cookie, form: { name: '  ' } });
        expect(response.status).toBe(400);
        expectFieldError(body, { inputId: 'rename-main', label: 'New name for Name of main', message: 'The name must be 1 to 100 characters.' });
        expect(inputTag(body, 'rename-main')).toContain('value="  "');
        // The other community is not affected.
        expect(inputTag(body, 'rename-other')).not.toContain('aria-invalid');
        expect(inputTag(body, 'rename-other')).toContain('value="Name of other"');
        expect(await communityName(env, 'main')).toBe('Name of main');
    });

    test('with a name that another community has shows the error next to that community\'s name field', async () => {
        const { env, cookie } = await ownerEnv();
        await createCommunity(env.DB, 'main');
        await createCommunity(env.DB, 'other');
        const { response, body } = await post(env, '/communities/main/rename', { cookie, form: { name: 'name of OTHER' } });
        expect(response.status).toBe(400);
        expectFieldError(body, { inputId: 'rename-main', label: 'New name for Name of main', message: 'A community with that name already exists.' });
        expect(inputTag(body, 'rename-main')).toContain('value="name of OTHER"');
        expect(await communityName(env, 'main')).toBe('Name of main');
    });

    test('with a name over 100 characters shows the error and keeps the name', async () => {
        const { env, cookie } = await ownerEnv();
        await createCommunity(env.DB, 'main');
        const long = 'x'.repeat(101);
        const { response, body } = await post(env, '/communities/main/rename', { cookie, form: { name: long } });
        expect(response.status).toBe(400);
        expectFieldError(body, { inputId: 'rename-main', label: 'New name for Name of main', message: 'The name must be 1 to 100 characters.' });
        expect(inputTag(body, 'rename-main')).toContain(`value="${long}"`);
        expect(await communityName(env, 'main')).toBe('Name of main');
    });

    test('with a bad name for an unknown community is a 404', async () => {
        const { env, cookie } = await ownerEnv();
        expect((await post(env, '/communities/nope/rename', { cookie, form: { name: ' ' } })).response.status).toBe(404);
    });

    test('an unknown community is a 404', async () => {
        const { env, cookie } = await ownerEnv();
        expect((await post(env, '/communities/nope/rename', { cookie, form: { name: 'x' } })).response.status).toBe(404);
    });
});

describe('the old rotate route', () => {
    test('no longer exists', async () => {
        const { env, cookie } = await ownerEnv();
        await createCommunity(env.DB, 'main');
        const before = await secretHash(env.DB, 'main');
        expect((await post(env, '/communities/main/rotate', { cookie })).response.status).toBe(404);
        expect(await secretHash(env.DB, 'main')).toBe(before);
    });
});

describe('deleting', () => {
    test('with an error only marks the dialog of that row to open', async () => {
        const { env, cookie } = await ownerEnv();
        await createCommunity(env.DB, 'main');
        await createCommunity(env.DB, 'other');
        const { body } = await post(env, '/communities/main/delete', { cookie, form: { confirm: 'wrong' } });
        expect(body.match(/data-open="true"/g)).toHaveLength(1);
        const openingTag = (id) => new RegExp(`<dialog id="${id}"[^>]*>`).exec(body)[0];
        expect(openingTag('delete-dialog-main')).toMatch(/ open[ >=]/);
        expect(openingTag('delete-dialog-other')).not.toMatch(/ open[ >=]/);
        expect(openingTag('delete-dialog-other')).not.toContain('data-open');
        // The error summary is inside the dialog.
        const dialog = /<dialog id="delete-dialog-main".*?<\/dialog>/s.exec(body)[0];
        expect(dialog).toContain('id="form-error"');
    });

    test('with the wrong text typed in is refused, on the same page', async () => {
        const { env, cookie } = await ownerEnv();
        await createCommunity(env.DB, 'main');
        for (const typed of ['main', 'name of main', 'Name of mai']) {
            const { response, body } = await post(env, '/communities/main/delete', { cookie, form: { confirm: typed } });
            expect(response.status, typed).toBe(400);
            expectFieldError(body, {
                inputId: 'confirm-main',
                label: 'Type Name of main to confirm',
                message: 'To delete &quot;Name of main&quot;, type its name exactly: Name of main',
            });
            expect(inputTag(body, 'confirm-main')).toContain(`value="${typed}"`);
            const tag = /<dialog id="delete-dialog-main"[^>]*>/.exec(body)[0];
            expect(tag).toMatch(/ open[ >=]/);
            expect(tag).toContain('data-open="true"');
            expect(await count(env, 'communities'), typed).toBe(1);
        }
    });

    test('with the name typed in removes the community', async () => {
        const { env, cookie } = await ownerEnv();
        await createCommunity(env.DB, 'main');
        const { response } = await post(env, '/communities/main/delete', { cookie, form: { confirm: 'Name of main' } });
        expect(response.status).toBe(303);
        expect(await count(env, 'communities')).toBe(0);
    });

    test('revokes the clip tokens of the community before it is removed', async () => {
        const { env, cookie } = await ownerEnv();
        await createCommunity(env.DB, 'main');
        await saveClipAccount(env, 'main', { twitchUserId: '9', displayName: 'C', accessToken: 'clip-access', refreshToken: 'clip-refresh', expiresAt: Date.now() + 3600_000 });
        const calls = [];
        network.use(twitchRevokeHandler({}, calls));
        const { response } = await post(env, '/communities/main/delete', { cookie, form: { confirm: 'Name of main' } });
        expect(response.status).toBe(303);
        expect(calls.map((call) => new URLSearchParams(call.body).get('token'))).toEqual(['clip-access', 'clip-refresh']);
        expect(await count(env, 'communities')).toBe(0);
    });

    test('does not revoke anything when the name is wrong', async () => {
        const { env, cookie } = await ownerEnv();
        await createCommunity(env.DB, 'main');
        await saveClipAccount(env, 'main', { twitchUserId: '9', displayName: 'C', accessToken: 'clip-access', refreshToken: 'clip-refresh', expiresAt: Date.now() + 3600_000 });
        const calls = [];
        network.use(twitchRevokeHandler({}, calls));
        await post(env, '/communities/main/delete', { cookie, form: { confirm: 'wrong' } });
        expect(calls).toHaveLength(0);
        expect(await count(env, 'communities')).toBe(1);
    });

    test('still removes the community when the revoke fails', async () => {
        const { env, cookie } = await ownerEnv();
        await createCommunity(env.DB, 'main');
        await saveClipAccount(env, 'main', { twitchUserId: '9', displayName: 'C', accessToken: 'clip-access', refreshToken: 'clip-refresh', expiresAt: Date.now() + 3600_000 });
        network.use(twitchRevokeHandler({ status: 500 }));
        await post(env, '/communities/main/delete', { cookie, form: { confirm: 'Name of main' } });
        expect(await count(env, 'communities')).toBe(0);
    });

    test('with the name typed in with extra spaces removes the community', async () => {
        const { env, cookie } = await ownerEnv();
        await createCommunity(env.DB, 'main');
        const { response } = await post(env, '/communities/main/delete', { cookie, form: { confirm: '  Name   of main ' } });
        expect(response.status).toBe(303);
        expect(await count(env, 'communities')).toBe(0);
    });

    test('with nothing typed in is refused', async () => {
        const { env, cookie } = await ownerEnv();
        await createCommunity(env.DB, 'main');
        const { response, body } = await post(env, '/communities/main/delete', { cookie, form: { confirm: '  ' } });
        expect(response.status).toBe(400);
        expect(body).toMatch(/<dialog id="delete-dialog-main"[^>]*data-open="true"/);
        expect(await count(env, 'communities')).toBe(1);
    });

    test('an unknown community is a 404', async () => {
        const { env, cookie } = await ownerEnv();
        expect((await post(env, '/communities/nope/delete', { cookie, form: { confirm: 'nope' } })).response.status).toBe(404);
    });
});

test('special characters in a community name are escaped in attribute values', async () => {
    const { env, cookie } = await ownerEnv();
    await createCommunity(env.DB, 'main');
    await env.DB.prepare('UPDATE communities SET name = ? WHERE id = ?').bind(`x" onfocus="alert(1)' <b>&`, 'main').run();
    const { body } = await get(env, '/communities', { cookie });
    const escaped = 'x&quot; onfocus=&quot;alert(1)&#39; &lt;b&gt;&amp;';
    expect(body).toContain(`value="${escaped}"`);
    expect(body).toContain(`aria-label="New name for ${escaped}"`);
    expect(body).toContain(`Type <code>${escaped}</code> to confirm`);
    expect(body).toContain(`data-confirm-name="${escaped}"`);
    expect(body).not.toContain('" onfocus=');

    const failed = await post(env, '/communities/main/delete', { cookie, form: { confirm: 'wrong' } });
    expect(failed.body).toContain(`type its name exactly: ${escaped}`);
    expect(failed.body).not.toContain('" onfocus=');
});

test('creating a community confirms it on the page that shows the secret, and only once', async () => {
    const { env, cookie } = await ownerEnv();
    const { response, body } = await post(env, '/communities/create', { cookie, form: { name: 'New' } });
    expect(response.status).toBe(200);
    expect(body).toContain(flashHtml('success', 'Community &quot;New&quot; created.'));
    expect(response.headers.getSetCookie().join('\n')).not.toContain('__Host-flash=');
    expect((await get(env, '/communities', { cookie })).body).not.toContain('class="flash');
});

test('renaming and deleting a community each show a message on the next page, once', async () => {
    const { env, cookie } = await ownerEnv();
    await createCommunity(env.DB, 'a');
    const renamed = await followRedirect(env, cookie, await post(env, '/communities/a/rename', { cookie, form: { name: 'Fresh' } }));
    expect(renamed.location).toBe('/communities');
    expect(renamed.body).toContain(flashHtml('success', 'Community renamed to &quot;Fresh&quot;.'));
    expect((await get(env, '/communities', { cookie })).body).not.toContain('class="flash');

    const deleted = await followRedirect(env, cookie, await post(env, '/communities/a/delete', { cookie, form: { confirm: 'Fresh' } }));
    expect(deleted.body).toContain(flashHtml('success', 'Community &quot;Fresh&quot; deleted.'));
});

test('a refused create, rename, or delete is a 400 with an alert summary and no flash message', async () => {
    const { env, cookie } = await ownerEnv();
    await createCommunity(env.DB, 'a');
    for (const [path, form] of [['/communities/create', { name: ' ' }], ['/communities/a/rename', { name: ' ' }], ['/communities/a/delete', { confirm: 'nope' }]]) {
        const { response, body } = await post(env, path, { cookie, form });
        expect(response.status, path).toBe(400);
        expect(body, path).toContain('id="form-error"');
        expect(body, path).not.toContain('class="flash');
    }
});

test('the summary of a create error is inside the create form, and the page has one summary', async () => {
    const { env, cookie } = await ownerEnv();
    await createCommunity(env.DB, 'a');
    const { body } = await post(env, '/communities/create', { cookie, form: { name: ' ' } });
    const summary = body.indexOf('id="form-error"');
    const createForm = body.indexOf('action="/communities/create"');
    expect(summary).toBeGreaterThan(createForm);
    expect(summary).toBeLessThan(body.indexOf('</form>', createForm));
    expect(body.match(/id="form-error"/g)).toHaveLength(1);
});

test('the summary of a rename error is near the top of the page, before the list', async () => {
    const { env, cookie } = await ownerEnv();
    await createCommunity(env.DB, 'a');
    const { body } = await post(env, '/communities/a/rename', { cookie, form: { name: ' ' } });
    const summary = body.indexOf('id="form-error"');
    expect(summary).toBeGreaterThan(body.indexOf('<h1>'));
    expect(summary).toBeLessThan(body.indexOf('<table'));
    expect(body.match(/id="form-error"/g)).toHaveLength(1);
});

test('the summary of a delete error is inside the dialog', async () => {
    const { env, cookie } = await ownerEnv();
    await createCommunity(env.DB, 'a');
    const { body } = await post(env, '/communities/a/delete', { cookie, form: { confirm: 'nope' } });
    const summary = body.indexOf('id="form-error"');
    expect(summary).toBeGreaterThan(body.indexOf('<dialog id="delete-dialog-a"'));
    expect(summary).toBeLessThan(body.indexOf('</dialog>'));
    expect(body.match(/id="form-error"/g)).toHaveLength(1);
});
