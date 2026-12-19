import { expect, test, vi } from 'vitest';
import { html } from 'hono/html';
import { page } from '../../src/portal/pages/layout.jsx';
import { createPortal } from '../../src/portal/index.js';
import { ADMIN_ORIGIN, count, flashHtml, get, htmxConfigFrom, makePortalEnv, post, send, signIn, withFlashCookie } from '../helpers/portal.js';
import { NotFoundError, RedirectError } from '../../src/portal/errors.js';
import { createCommunity, enableFeature } from '../helpers/communities.js';

function expectSecurityHeaders(response) {
    expect(response.headers.get('Content-Security-Policy')).toContain("default-src 'none'");
    expect(response.headers.get('Strict-Transport-Security')).toContain('max-age=');
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(response.headers.get('Referrer-Policy')).toBe('same-origin');
    expect(response.headers.get('Cache-Control')).toBe('no-store');
}

test('the home page for a signed-out visitor offers each enabled provider', async () => {
    const env = makePortalEnv({ DISCORD_CLIENT_SECRET: undefined });
    const { response, body } = await get(env, '/');
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toMatch(/^text\/html/i);
    expect(body).toContain('href="/login/twitch"');
    expect(body).not.toContain('/login/discord');
});

test('pages contain no inline scripts or styles', async () => {
    const env = makePortalEnv();
    await createCommunity(env.DB, 'main');
    const { cookie } = await signIn(env, { owner: true });
    for (const path of ['/', '/communities', '/owners', '/users', '/account', '/c/main', '/c/main/people', '/c/main/secret']) {
        const { body } = await get(env, path, { cookie });
        // The one script is the portal script, which the CSP allows from this site.
        expect(body.replace('<script type="module" src="/js/portal.js"></script>', ''), path).not.toMatch(/<script/i);
        expect(body, path).not.toMatch(/\sstyle=/i);
        expect(body, path).not.toMatch(/\son[a-z]+=/i);
    }
});

test('the security headers have the documented values', async () => {
    const { response } = await get(makePortalEnv(), '/');
    expect(response.headers.get('Content-Security-Policy')).toBe("default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'self'; img-src 'self' https://static-cdn.jtvnw.net https://clips-media-assets2.twitch.tv; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
    expect(response.headers.get('Strict-Transport-Security')).toBe('max-age=31536000; includeSubDomains');
});

test('every kind of response has the security headers', async () => {
    const env = makePortalEnv();
    const { cookie } = await signIn(env, { owner: true });
    const responses = [
        (await get(env, '/')).response,
        (await get(env, '/nowhere')).response,
        (await get(env, '/logout')).response,
        (await post(env, '/logout', { origin: 'https://evil.test' })).response,
        (await get(env, '/login/twitch')).response,
        (await get(env, '/communities')).response,
        (await get(env, '/communities', { cookie })).response,
        (await post(env, '/logout', { cookie })).response,
    ];
    expect(responses.map((r) => r.status)).toEqual([200, 404, 405, 403, 302, 303, 200, 303]);
    for (const response of responses) {
        expectSecurityHeaders(response);
    }
});

test('unknown paths return the 404 page', async () => {
    for (const path of ['/nowhere', '/c/', '/c/UPPER', '/invite/short', '/login/', '/communities/x']) {
        const { response, body } = await get(makePortalEnv(), path);
        expect(response.status, path).toBe(404);
        expect(body, path).toContain('Not found');
    }
});

test('a path with a route for another method returns 405 with an Allow header', async () => {
    const env = makePortalEnv();
    const { cookie } = await signIn(env, { owner: true });

    const logout = await get(env, '/logout');
    expect(logout.response.status).toBe(405);
    expect(logout.response.headers.get('Allow')).toBe('POST');

    const home = await post(env, '/', { cookie });
    expect(home.response.status).toBe(405);
    expect(home.response.headers.get('Allow')).toBe('GET, HEAD');

    for (const method of ['PUT', 'DELETE', 'PATCH', 'OPTIONS']) {
        const { response } = await send(env, method, '/', { cookie, origin: ADMIN_ORIGIN, headers: { Origin: ADMIN_ORIGIN } });
        expect(response.status, method).toBe(405);
    }
});

test('HEAD works like GET', async () => {
    const { response, body } = await send(makePortalEnv(), 'HEAD', '/');
    expect(response.status).toBe(200);
    expect(body).toBe('');
});

// A request that changes data must come from this site: the Origin must match exactly.
async function ownerPostStatus(method, { origin, contentType = 'application/x-www-form-urlencoded', fetchSite } = {}) {
    const env = makePortalEnv();
    const { cookie } = await signIn(env, { owner: true });
    const headers = { Cookie: cookie, 'Content-Type': contentType };
    if (origin !== undefined) {
        headers.Origin = origin;
    }
    if (fetchSite !== undefined) {
        headers['Sec-Fetch-Site'] = fetchSite;
    }
    const request = new Request(`${ADMIN_ORIGIN}/communities/create`, { method, headers, body: 'name=X' });
    const response = await createPortalFetch(env, request);
    return { status: response.status, created: await count(env, 'communities') };
}

test.each([
    [undefined],
    ['null'],
    ['https://evil.test'],
    ['http://admin.example.com'],
    ['https://admin.example.com.evil.test'],
    [`${ADMIN_ORIGIN}/`],
    ['https://bot.example.com'],
])('a POST with the Origin %j is rejected and changes nothing', async (origin) => {
    expect(await ownerPostStatus('POST', { origin })).toEqual({ status: 403, created: 0 });
});

test.each([['PUT'], ['DELETE'], ['PATCH']])('a %s without the exact Origin is rejected', async (method) => {
    expect((await ownerPostStatus(method, { origin: 'https://evil.test' })).status).toBe(403);
});

test.each([['text/plain'], ['application/json'], ['multipart/form-data; boundary=x']])('a cross-origin POST with the content type %s is rejected', async (contentType) => {
    expect((await ownerPostStatus('POST', { origin: 'https://evil.test', contentType })).status).toBe(403);
});

test.each([['cross-site'], ['none']])('a POST with Sec-Fetch-Site %s and no Origin is rejected', async (fetchSite) => {
    expect((await ownerPostStatus('POST', { fetchSite })).status).toBe(403);
});

test('a POST with the exact Origin is accepted, for a form and for another content type', async () => {
    const env = makePortalEnv();
    const { cookie } = await signIn(env, { owner: true });
    const form = await post(env, '/communities/create', { cookie, form: { name: 'X' } });
    expect(form.response.status).toBe(200);
    expect(await count(env, 'communities')).toBe(1);

    const headers = { Cookie: cookie, Origin: ADMIN_ORIGIN, 'Content-Type': 'application/json' };
    const json = await createPortalFetch(env, new Request(`${ADMIN_ORIGIN}/communities/create`, { method: 'POST', headers, body: '{}' }));
    // The Origin check passes. The empty form then fails validation.
    expect(json.status).toBe(400);
});

function createPortalFetch(env, request) {
    return createPortal().fetch(request, env);
}

test('pages that need a user send signed-out visitors to the home page', async () => {
    const env = makePortalEnv();
    await createCommunity(env.DB, 'main');
    for (const path of ['/communities', '/owners', '/users', '/account', '/c/main', '/c/main/people', '/c/main/secret']) {
        const { response } = await get(env, path);
        expect(response.status, path).toBe(303);
        expect(response.headers.get('Location'), path).toBe('/');
    }
    for (const path of ['/communities/create', '/owners/invite', '/c/main/people/invite', '/c/main/secret/rotate', '/communities/main/delete']) {
        const { response } = await post(env, path, { form: { name: 'x', confirm: 'Name of main' } });
        expect(response.status, path).toBe(303);
    }
    expect(await count(env, 'communities')).toBe(1);
});

test('an expired session is treated as signed out', async () => {
    const env = makePortalEnv();
    const { cookie } = await signIn(env, { owner: true });
    await env.DB.prepare("UPDATE sessions SET expires_at = datetime('now', '-1 second')").run();
    const { response } = await get(env, '/communities', { cookie });
    expect(response.status).toBe(303);
});

test('a garbage session cookie is treated as signed out', async () => {
    const env = makePortalEnv();
    for (const cookie of ['__Host-session=nope', `__Host-session=${'x'.repeat(43)}`, '__proto__=1']) {
        const { response } = await get(env, '/communities', { cookie });
        expect(response.status, cookie).toBe(303);
    }
});

test('a display name is escaped everywhere it is shown', async () => {
    const env = makePortalEnv();
    const evil = '<script>alert(1)</script>';
    const { cookie } = await signIn(env, { name: evil, owner: true });
    const { body } = await get(env, '/communities', { cookie });
    expect(body).not.toContain(evil);
    expect(body).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
});

test('the navigation marks the current page', async () => {
    const env = makePortalEnv();
    const { cookie } = await signIn(env, { owner: true });
    const { body } = await get(env, '/owners', { cookie });
    expect(body).toContain('<a href="/owners" aria-current="page">System owners</a>');
    expect(body).toContain('<a href="/users">Users</a>');
    expect(body.match(/aria-current/g)).toHaveLength(1);
});

test('a database failure returns a 500 error page with the headers, and logs the error', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const env = makePortalEnv();
    env.DB = { prepare() { throw new Error('db down'); } };
    const { response, body } = await get(env, '/', { cookie: '__Host-session=' + 'a'.repeat(43) });
    expect(response.status).toBe(500);
    expect(body).toContain('<div class="flash error" role="alert" tabindex="-1">Something went wrong. If you were saving a change, check whether it was saved, then try again.</div>');
    expect(body).toContain('<title>Error: Something went wrong - Nightbot Extended</title>');
    expectSecurityHeaders(response);
    expect(errors.mock.calls[0][1].message).toBe('db down');
});

// Routes under /c/:community.

test('/c/<community> needs access to the community', async () => {
    const env = makePortalEnv();
    await createCommunity(env.DB, 'main');
    const editor = await signIn(env, { roles: { main: 'editor' } });
    const outsider = await signIn(env);
    expect((await get(env, '/c/main', { cookie: editor.cookie })).response.status).toBe(200);
    expect((await get(env, '/c/main', { cookie: outsider.cookie })).response.status).toBe(404);
    expect((await get(env, '/c/main')).response.status).toBe(303);
});

// Feature pages.

const notesFeature = {
    id: 'notes',
    label: 'Notes <b>',
    portal(app) {
        app.get('/*', (c) => page(c, 'Notes', html`<p>notes for ${c.get('community').name}: ${c.req.method} ${c.req.path}</p>`));
        app.post('/', (c) => page(c, 'Notes', html`<p>posted to ${c.get('community').id} for ${c.get('feature').id}</p>`));
    },
};
const chatOnlyFeature = { id: 'chatonly', label: 'Chat only', commands: {} };
const features = { notes: notesFeature, chatonly: chatOnlyFeature };

async function setUp(roles = { main: 'editor' }) {
    const env = makePortalEnv();
    await createCommunity(env.DB, 'main');
    await createCommunity(env.DB, 'other');
    await enableFeature(env.DB, 'main', 'notes');
    const { cookie } = await signIn(env, { roles });
    return { env, cookie };
}

test('registered features are listed on the community page and served under /c/<id>/<slug>', async () => {
    const { env, cookie } = await setUp();

    const home = await get(env, '/c/main', { cookie, features });
    expect(home.body).toContain('Notes &lt;b&gt;');
    expect(home.body).toContain('href="/c/main/notes"');

    const result = await get(env, '/c/main/notes/deep/path', { cookie, features });
    expect(result.response.status).toBe(200);
    expect(result.body).toContain('notes for Name of main: GET /c/main/notes/deep/path');
});

test('with no features registered, the community page says so', async () => {
    const { env, cookie } = await setUp();
    const { body } = await get(env, '/c/main', { cookie, features: {} });
    expect(body).toContain('No features yet');
});

test('features without portal pages get a checkbox but no link, and are not served', async () => {
    const { env, cookie } = await setUp();
    await enableFeature(env.DB, 'main', 'chatonly');
    const home = await get(env, '/c/main', { cookie, features });
    expect(home.body).toContain('value="chatonly"');
    expect(home.body).not.toContain('href="/c/main/chatonly"');
    expect((await get(env, '/c/main/chatonly', { cookie, features })).response.status).toBe(404);
});

test('feature pages need access to that community, and unknown features are a 404', async () => {
    const { env, cookie } = await setUp();
    expect((await get(env, '/c/other/notes', { cookie, features })).response.status).toBe(404);
    expect((await get(env, '/c/main/unknown', { cookie, features })).response.status).toBe(404);
    expect((await get(env, '/c/main/people/unknown', { cookie, features })).response.status).toBe(404);
    for (const slug of ['__proto__', 'constructor', 'toString']) {
        expect((await get(env, `/c/main/${slug}`, { cookie, features })).response.status, slug).toBe(404);
    }
});

test('a feature route answers 405 with an Allow header for a method it does not have', async () => {
    const { env, cookie } = await setUp();
    const put = await send(env, 'PUT', '/c/main/notes', { cookie, features, headers: { Origin: ADMIN_ORIGIN } });
    expect(put.response.status).toBe(405);
    expect(put.response.headers.get('Allow')).toBe('GET, HEAD, POST');
    const postToDeep = await post(env, '/c/main/notes/deep', { cookie, features });
    expect(postToDeep.response.status).toBe(405);
    expect(postToDeep.response.headers.get('Allow')).toBe('GET, HEAD');
});

test('a feature route runs with the community and the feature already set, and signed-out visitors are redirected', async () => {
    const { env, cookie } = await setUp();
    const result = await post(env, '/c/main/notes', { cookie, features });
    expect(result.body).toContain('posted to main for notes');
    const signedOut = await get(env, '/c/main/notes', { features });
    expect(signedOut.response.status).toBe(303);
    expect(signedOut.response.headers.get('Location')).toBe('/');
});

// Gating by feature.

const FEATURE_OFF = 'That feature isn&#39;t enabled for this community.';

const DEEP = '/c/main/notes/deep/path';

test('the main page of a feature that is off opens, and every other page is a 404 with a message, for GET and POST', async () => {
    const { env, cookie } = await setUp();
    await env.DB.prepare("UPDATE community_features SET enabled = 0 WHERE feature_id = 'notes'").run();
    const main = await get(env, '/c/main/notes', { cookie, features });
    expect(main.response.status).toBe(200);
    expect(main.body).toContain('notes for Name of main');
    const deep = await get(env, DEEP, { cookie, features });
    expect(deep.response.status).toBe(404);
    expect(deep.body).toContain(FEATURE_OFF);
    expect(deep.body).not.toContain('notes for');
    const posted = await post(env, '/c/main/notes', { cookie, features });
    expect(posted.response.status).toBe(404);
    expect(posted.body).toContain(FEATURE_OFF);
    expect(posted.body).not.toContain('posted to');
});

// A feature with pages for several methods. Its availableWhenOff is `list`.
function keepingFeature(list) {
    return {
        notes: {
            ...notesFeature,
            availableWhenOff: list,
            portal(app) {
                app.get('/', (c) => page(c, 'Notes', html`<p>on: ${String(c.get('featureIsOn'))}</p>`));
                app.post('/', (c) => c.text(`posted: ${String(c.get('featureIsOn'))}`));
                app.get('/other', (c) => c.text('other get'));
                app.post('/other', (c) => c.text('other post'));
                app.get('/third', (c) => c.text('third'));
            },
        },
    };
}

test('a feature keeps the routes in availableWhenOff while it is off, and tells them it is off', async () => {
    const { env, cookie } = await setUp();
    const keeping = keepingFeature(['POST /', 'GET /other']);
    expect((await get(env, '/c/main/notes', { cookie, features: keeping })).body).toContain('on: true');
    await env.DB.prepare('DELETE FROM community_features').run();
    expect((await get(env, '/c/main/notes', { cookie, features: keeping })).body).toContain('on: false');
    expect((await post(env, '/c/main/notes', { cookie, features: keeping })).body).toBe('posted: false');
    expect((await get(env, '/c/main/notes/other', { cookie, features: keeping })).body).toBe('other get');
    // A path that is not in the list stays a 404.
    expect((await get(env, '/c/main/notes/third', { cookie, features: keeping })).response.status).toBe(404);
});

test('a listed POST route is allowed while the feature is off, and still needs the Origin check', async () => {
    const { env, cookie } = await setUp();
    await env.DB.prepare('DELETE FROM community_features').run();
    const keeping = keepingFeature(['POST /other']);
    const posted = await post(env, '/c/main/notes/other', { cookie, features: keeping });
    expect(posted.response.status).toBe(200);
    expect(posted.body).toBe('other post');
    expect((await post(env, '/c/main/notes/other', { cookie, features: keeping, origin: 'https://evil.test' })).response.status).toBe(403);
});

test('a method that is not in availableWhenOff stays a 404 while the feature is off', async () => {
    const { env, cookie } = await setUp();
    await env.DB.prepare('DELETE FROM community_features').run();
    const keeping = keepingFeature(['GET /other']);
    expect((await get(env, '/c/main/notes/other', { cookie, features: keeping })).response.status).toBe(200);
    expect((await post(env, '/c/main/notes/other', { cookie, features: keeping })).response.status).toBe(404);
});

test('HEAD follows GET while the feature is off', async () => {
    const { env, cookie } = await setUp();
    await env.DB.prepare('DELETE FROM community_features').run();
    const keeping = keepingFeature(['GET /other']);
    for (const [path, status] of [['/c/main/notes', 200], ['/c/main/notes/other', 200], ['/c/main/notes/third', 404]]) {
        expect((await send(env, 'HEAD', path, { cookie, features: keeping })).response.status, path).toBe(status);
    }
});

test('a feature that has never been saved is off, and another community having it on does not count', async () => {
    const { env, cookie } = await setUp({ main: 'editor', other: 'editor' });
    const result = await get(env, '/c/other/notes/deep/path', { cookie, features });
    expect(result.response.status).toBe(404);
    expect(result.body).toContain(FEATURE_OFF);
    expect((await get(env, DEEP, { cookie, features })).response.status).toBe(200);
});

// Saving features.

const tickedForm = (...ids) => new URLSearchParams(ids.map((id) => ['feature', id]));
const postFeatures = (env, community, cookie, ids) => send(env, 'POST', `/c/${community}/features`, {
    cookie,
    features,
    form: tickedForm(...ids),
});

test('an admin saving features with nothing ticked turns them off and goes back to the community page', async () => {
    const { env, cookie } = await setUp({ main: 'admin' });
    const result = await postFeatures(env, 'main', cookie, []);
    expect(result.response.status).toBe(303);
    expect(result.response.headers.get('Location')).toBe('/c/main');
    expect((await get(env, DEEP, { cookie, features })).response.status).toBe(404);
});

test('an admin saving features turns the ticked ones on', async () => {
    const { env, cookie } = await setUp({ main: 'admin' });
    await postFeatures(env, 'main', cookie, []);
    await postFeatures(env, 'main', cookie, ['notes']);
    expect((await get(env, '/c/main/notes', { cookie, features })).response.status).toBe(200);
});

test('an admin saving features turns the unticked ones off', async () => {
    const { env, cookie } = await setUp({ main: 'admin' });
    await postFeatures(env, 'main', cookie, ['chatonly']);
    expect(await count(env, 'community_features', "feature_id = 'notes' AND enabled = 1")).toBe(0);
    expect(await count(env, 'community_features', "feature_id = 'chatonly' AND enabled = 1")).toBe(1);
});

test('saving features ignores ids that are not registered', async () => {
    const { env, cookie } = await setUp({ main: 'admin' });
    await postFeatures(env, 'main', cookie, ['notes', 'nope', '__proto__']);
    expect(await count(env, 'community_features', "feature_id NOT IN ('notes', 'chatonly')")).toBe(0);
    expect((await get(env, '/c/main/notes', { cookie, features })).response.status).toBe(200);
});

test('a signed-out visitor cannot save features', async () => {
    const { env } = await setUp({ main: 'admin' });
    const result = await send(env, 'POST', '/c/main/features', { features, form: tickedForm('chatonly') });
    expect(result.response.status).toBe(303);
    expect(result.response.headers.get('Location')).toBe('/');
    expect(await count(env, 'community_features', "enabled = 1")).toBe(1);
    expect(await count(env, 'community_features', "feature_id = 'chatonly'")).toBe(0);
});

test('an owner can save features for any community, and only that community changes', async () => {
    const { env } = await setUp();
    const owner = await signIn(env, { owner: true });
    await postFeatures(env, 'other', owner.cookie, ['notes']);
    expect(await count(env, 'community_features', "community_id = 'other' AND enabled = 1")).toBe(1);
    await postFeatures(env, 'main', owner.cookie, []);
    expect(await count(env, 'community_features', "community_id = 'other' AND enabled = 1")).toBe(1);
    expect(await count(env, 'community_features', "community_id = 'main' AND enabled = 1")).toBe(0);
});

test('an editor cannot save features', async () => {
    const { env, cookie } = await setUp({ main: 'editor' });
    const result = await postFeatures(env, 'main', cookie, []);
    expect(result.response.status).toBe(403);
    expect(await count(env, 'community_features', "community_id = 'main' AND enabled = 1")).toBe(1);
});

test('an admin of one community cannot save features of another', async () => {
    const { env, cookie } = await setUp({ main: 'admin' });
    const result = await postFeatures(env, 'other', cookie, ['notes']);
    expect(result.response.status).toBe(404);
    expect(await count(env, 'community_features', "community_id = 'other'")).toBe(0);
});

test('saving features needs the same origin', async () => {
    const { env, cookie } = await setUp({ main: 'admin' });
    const result = await send(env, 'POST', '/c/main/features', { cookie, features, form: tickedForm(), origin: null });
    expect(result.response.status).toBe(403);
    expect(await count(env, 'community_features', "enabled = 1")).toBe(1);
});

test('an htmx POST with an error response keeps its URL out of the address bar', async () => {
    const { env, cookie } = await setUp({ main: 'admin' });
    const htmx = { 'HX-Request': 'true', 'HX-Boosted': 'true' };
    const result = await send(env, 'POST', '/c/main/features', { cookie, features, form: tickedForm(), origin: null, headers: htmx });
    expect(result.response.status).toBe(403);
    expect(result.response.headers.get('HX-Push-Url')).toBe('false');
});

test('a boosted htmx POST that does not redirect keeps its URL out of the address bar', async () => {
    const { env, cookie } = await setUp();
    const htmx = { 'HX-Request': 'true', 'HX-Boosted': 'true' };
    const boosted = await post(env, '/c/main/notes', { cookie, features, headers: htmx });
    expect(boosted.response.status).toBe(200);
    expect(boosted.response.headers.get('HX-Push-Url')).toBe('false');
    const plain = await post(env, '/c/main/notes', { cookie, features });
    expect(plain.response.headers.get('HX-Push-Url')).toBeNull();
    const get = await send(env, 'GET', '/c/main/notes', { cookie, features, headers: htmx });
    expect(get.response.headers.get('HX-Push-Url')).toBeNull();
});

test('htmx keeps no pages in its history cache, so a secret shown once is not stored', async () => {
    const { env, cookie } = await setUp();
    const { body } = await get(env, '/c/main', { cookie, features });
    expect(htmxConfigFrom(body)).toMatchObject({ historyCacheSize: 0, refreshOnHistoryMiss: true });
});

test('a boosted htmx POST gets the same redirect and flash cookie as a plain form post', async () => {
    const env = makePortalEnv();
    const { cookie } = await signIn(env, { owner: true });
    const plain = await post(env, '/logout', { cookie });
    const boosted = await post(env, '/logout', { cookie, headers: { 'HX-Request': 'true', 'HX-Boosted': 'true' } });
    for (const { response } of [plain, boosted]) {
        expect(response.status).toBe(303);
        expect(response.headers.get('Location')).toBe('/');
        expect(response.headers.get('HX-Push-Url')).toBeNull();
        expect(response.headers.getSetCookie().some((line) => line.startsWith('__Host-flash='))).toBe(true);
    }
});

// Errors that handlers throw. The feature apps here throw them from a sub-app of the portal.

async function getThrown(error) {
    const { env, cookie } = await setUp();
    const throwing = {
        ...notesFeature,
        portal(app) {
            app.get('/throw', () => { throw error; });
        },
    };
    const result = await get(env, '/c/main/notes/throw', { cookie, features: { notes: throwing } });
    return { ...result, env, cookie };
}

test('a thrown NotFoundError gives the 404 page, and is not logged', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { response, body } = await getThrown(new NotFoundError());
    expect(response.status).toBe(404);
    expect(body).toContain('That page does not exist.');
    expectSecurityHeaders(response);
    expect(errors).not.toHaveBeenCalled();
});

test('a thrown RedirectError redirects with an error flash, and is not logged', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { response, env, cookie } = await getThrown(new RedirectError('/account', 'Nope.'));
    expect(response.status).toBe(303);
    expect(response.headers.get('Location')).toBe('/account');
    const after = await get(env, '/account', { cookie: withFlashCookie(cookie, response) });
    expect(after.body).toContain(flashHtml('error', 'Nope.'));
    expect(errors).not.toHaveBeenCalled();
});

test('any other thrown error gives the 500 page, and is logged', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { response } = await getThrown(new Error('bug'));
    expect(response.status).toBe(500);
    expect(errors.mock.calls[0][1].message).toBe('bug');
});

test('the error log does not contain the cause of an error', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const thrown = new Error('bug', { cause: { body: { access_token: 'leaked-token' } } });
    const { response } = await getThrown(thrown);
    expect(response.status).toBe(500);
    expect(JSON.stringify(errors.mock.calls)).not.toContain('leaked-token');
    expect(errors.mock.calls[0]).not.toContain(thrown);
});
