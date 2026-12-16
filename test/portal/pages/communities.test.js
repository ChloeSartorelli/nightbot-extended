import { describe, expect, test } from 'vitest';
import { count, expectFieldError, flashHtml, followRedirect, get, inputTag, makePortalEnv, post, signIn } from '../../helpers/portal.js';
import { createCommunity } from '../../helpers/communities.js';

function secretFrom(body) {
    return /<pre>([0-9a-f]{64})<\/pre>/.exec(body)?.[1] ?? null;
}

async function ownerEnv() {
    const env = makePortalEnv();
    const owner = await signIn(env, { owner: true });
    return { env, cookie: owner.cookie };
}

const communityName = (env, id) => env.DB.prepare('SELECT name FROM communities WHERE id = ?').bind(id).first('name');
const secretHash = (env, id) => env.DB.prepare('SELECT secret_hash FROM communities WHERE id = ?').bind(id).first('secret_hash');

// The routes check the permission before they do anything.
describe('a non-owner', () => {
    test('cannot open the list', async () => {
        const env = makePortalEnv();
        const admin = await signIn(env, {});
        expect((await get(env, '/communities', { cookie: admin.cookie })).response.status).toBe(403);
    });

    test.each([
        ['/communities/create', { id: 'new', name: 'New' }],
        ['/communities/a/rename', { name: 'Hacked' }],
        ['/communities/a/rotate', {}],
        ['/communities/a/delete', { confirm: 'a' }],
    ])('cannot post to %s', async (path, form) => {
        const env = makePortalEnv();
        await createCommunity(env.DB, 'a');
        const admin = await signIn(env, { roles: { a: 'admin' } });
        const hashBefore = await secretHash(env, 'a');
        expect((await post(env, path, { cookie: admin.cookie, form })).response.status).toBe(403);
        expect(await count(env, 'communities')).toBe(1);
        expect(await communityName(env, 'a')).toBe('Name of a');
        expect(await secretHash(env, 'a')).toBe(hashBefore);
    });
});

test('the list shows each community with the name escaped', async () => {
    const { env, cookie } = await ownerEnv();
    await env.DB.prepare("INSERT INTO communities VALUES ('x', '<img src=x onerror=alert(1)>', 'h')").run();
    const { response, body } = await get(env, '/communities', { cookie });
    expect(response.status).toBe(200);
    expect(body).not.toContain('<img src=x');
    expect(body).toContain('&lt;img src=x');
});

test('the forms say what the ID must be and what to type to delete', async () => {
    const { env, cookie } = await ownerEnv();
    await createCommunity(env.DB, 'x');
    const { body } = await get(env, '/communities', { cookie });
    expect(body).toContain('aria-describedby="id-hint"');
    expect(body).toContain('Type <code>x</code> to confirm');
});

test('creating a community shows the Nightbot command with its secret, once', async () => {
    const { env, cookie } = await ownerEnv();
    const { response, body } = await post(env, '/communities/create', { cookie, form: { id: 'main', name: 'My Channel' } });
    expect(response.status).toBe(200);
    const secret = secretFrom(body);
    expect(secret).not.toBe(null);
    expect(body).toContain(`$(urlfetch https://bot.example.com/${secret}/run?$(query))`);
    expect(await count(env, 'communities')).toBe(1);
    expect(secretFrom((await get(env, '/communities', { cookie })).body)).toBe(null);
});

test('creating a community with a bad ID shows the error', async () => {
    const { env, cookie } = await ownerEnv();
    const { response, body } = await post(env, '/communities/create', { cookie, form: { id: 'UPPER', name: 'X' } });
    expect(response.status).toBe(400);
    expectFieldError(body, { inputId: 'create-id', label: 'ID', message: 'The ID must be 1 to 32 characters: a-z, 0-9, and &quot;-&quot;.' });
    // The user's input is kept in both fields.
    expect(inputTag(body, 'create-id')).toContain('value="UPPER"');
    expect(inputTag(body, 'create-name')).toContain('value="X"');
    // The ID hint stays in aria-describedby after the error message.
    expect(inputTag(body, 'create-id')).toContain('aria-describedby="create-id_error id-hint"');
    expect(await count(env, 'communities')).toBe(0);
});

test('creating a community with a bad name shows the error next to the name', async () => {
    const { env, cookie } = await ownerEnv();
    const { response, body } = await post(env, '/communities/create', { cookie, form: { id: 'fine', name: '  ' } });
    expect(response.status).toBe(400);
    expectFieldError(body, { inputId: 'create-name', label: 'Name', message: 'The name must be 1 to 100 characters.' });
    expect(inputTag(body, 'create-id')).toContain('value="fine"');
    expect(inputTag(body, 'create-id')).not.toContain('aria-invalid');
    expect(await count(env, 'communities')).toBe(0);
});

test('creating a community with an ID that is taken shows the error next to the ID', async () => {
    const { env, cookie } = await ownerEnv();
    await createCommunity(env.DB, 'main');
    const { response, body } = await post(env, '/communities/create', { cookie, form: { id: 'main', name: 'Again' } });
    expect(response.status).toBe(400);
    expectFieldError(body, { inputId: 'create-id', label: 'ID', message: 'That ID is already in use.' });
    expect(await count(env, 'communities')).toBe(1);
});

test('the list page has no error markup when there is no error', async () => {
    const { env, cookie } = await ownerEnv();
    await createCommunity(env.DB, 'main');
    const { body } = await get(env, '/communities', { cookie });
    expect(body).not.toContain('form-error');
    expect(body).not.toContain('aria-invalid');
    expect(inputTag(body, 'create-id')).toContain('aria-describedby="id-hint"');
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

describe('rotating', () => {
    test('shows the new secret once', async () => {
        const { env, cookie } = await ownerEnv();
        await createCommunity(env.DB, 'main');
        const before = await secretHash(env, 'main');
        const { response, body } = await post(env, '/communities/main/rotate', { cookie });
        expect(response.status).toBe(200);
        expect(secretFrom(body)).not.toBe(null);
        expect(await secretHash(env, 'main')).not.toBe(before);
        expect(secretFrom((await get(env, '/communities', { cookie })).body)).toBe(null);
    });

    test('an unknown community is a 404', async () => {
        const { env, cookie } = await ownerEnv();
        expect((await post(env, '/communities/nope/rotate', { cookie })).response.status).toBe(404);
    });
});

describe('deleting', () => {
    test('with the wrong text typed in is refused', async () => {
        const { env, cookie } = await ownerEnv();
        await createCommunity(env.DB, 'main');
        const { response, body } = await post(env, '/communities/main/delete', { cookie, form: { confirm: 'Main' } });
        expect(response.status).toBe(400);
        expectFieldError(body, {
            inputId: 'confirm-main',
            label: 'Type main to confirm',
            message: 'To delete &quot;Name of main&quot;, type its ID exactly: main',
        });
        expect(inputTag(body, 'confirm-main')).toContain('value="Main"');
        expect(await count(env, 'communities')).toBe(1);
    });

    test('with the ID typed in removes the community', async () => {
        const { env, cookie } = await ownerEnv();
        await createCommunity(env.DB, 'main');
        const { response } = await post(env, '/communities/main/delete', { cookie, form: { confirm: 'main' } });
        expect(response.status).toBe(303);
        expect(await count(env, 'communities')).toBe(0);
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
    expect(body).not.toContain('" onfocus=');
});

test('creating a community confirms it on the page that shows the secret, and only once', async () => {
    const { env, cookie } = await ownerEnv();
    const { response, body } = await post(env, '/communities/create', { cookie, form: { id: 'new', name: 'New' } });
    expect(response.status).toBe(200);
    expect(body).toContain(flashHtml('success', 'Community &quot;new&quot; created.'));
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

    const deleted = await followRedirect(env, cookie, await post(env, '/communities/a/delete', { cookie, form: { confirm: 'a' } }));
    expect(deleted.body).toContain(flashHtml('success', 'Community &quot;a&quot; deleted.'));
});

test('rotating a secret confirms it on the page that shows the new secret', async () => {
    const { env, cookie } = await ownerEnv();
    await createCommunity(env.DB, 'a');
    const { body } = await post(env, '/communities/a/rotate', { cookie });
    expect(body).toContain(flashHtml('success', 'Secret for &quot;a&quot; rotated.'));
});

test('a refused create, rename, or delete is a 400 with an alert summary and no flash message', async () => {
    const { env, cookie } = await ownerEnv();
    await createCommunity(env.DB, 'a');
    for (const [path, form] of [['/communities/create', { id: 'BAD', name: 'X' }], ['/communities/a/rename', { name: ' ' }], ['/communities/a/delete', { confirm: 'nope' }]]) {
        const { response, body } = await post(env, path, { cookie, form });
        expect(response.status, path).toBe(400);
        expect(body, path).toContain('id="form-error"');
        expect(body, path).not.toContain('class="flash');
    }
});

test('the summary of a create error is inside the create form, and the page has one summary', async () => {
    const { env, cookie } = await ownerEnv();
    await createCommunity(env.DB, 'a');
    const { body } = await post(env, '/communities/create', { cookie, form: { id: 'BAD', name: 'X' } });
    const summary = body.indexOf('id="form-error"');
    const createForm = body.indexOf('action="/communities/create"');
    expect(summary).toBeGreaterThan(createForm);
    expect(summary).toBeLessThan(body.indexOf('</form>', createForm));
    expect(body.match(/id="form-error"/g)).toHaveLength(1);
});

test.each([
    ['rename', '/communities/a/rename', { name: ' ' }],
    ['delete', '/communities/a/delete', { confirm: 'nope' }],
])('the summary of a %s error is near the top of the page, before the list', async (_name, path, form) => {
    const { env, cookie } = await ownerEnv();
    await createCommunity(env.DB, 'a');
    const { body } = await post(env, path, { cookie, form });
    const summary = body.indexOf('id="form-error"');
    expect(summary).toBeGreaterThan(body.indexOf('<h1>'));
    expect(summary).toBeLessThan(body.indexOf('<table'));
    expect(body.match(/id="form-error"/g)).toHaveLength(1);
});
