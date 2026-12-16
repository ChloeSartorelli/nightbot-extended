import { expect, test } from 'vitest';
import { Hono } from 'hono';
import { flashNow, redirectWithError, setFlash } from '../../src/portal/flash.js';
import { page } from '../../src/portal/pages/layout.jsx';
import { flashHtml } from '../helpers/portal.js';

// A small app that sets a message and shows pages, so the helper is tested on its own.
function makeApp() {
    const app = new Hono();
    app.post('/set', (c) => {
        setFlash(c, c.req.query('type'), c.req.query('text'));
        return c.redirect('/show', 303);
    });
    app.post('/refuse', (c) => redirectWithError(c, '/show', 'Not allowed.'));
    app.get('/show', (c) => page(c, 'Show', 'Page'));
    app.get('/now', (c) => {
        flashNow(c, 'success', 'Right now.');
        return page(c, 'Now', 'Page');
    });
    return app;
}

const env = { OWNER_IDS: '' };
const request = (app, method, path, cookie) => app.fetch(
    new Request(`https://admin.example.com${path}`, { method, headers: cookie ? { Cookie: cookie } : {} }),
    env,
);
const flashPair = (response) => response.headers.getSetCookie().find((line) => line.startsWith('__Host-flash='))?.split(';')[0];

test('setFlash sets a short-lived, protected cookie', async () => {
    const response = await request(makeApp(), 'POST', '/set?type=success&text=Saved.');
    const line = response.headers.getSetCookie().find((entry) => entry.startsWith('__Host-flash='));
    expect(line).toContain('HttpOnly');
    expect(line).toContain('Secure');
    expect(line).toContain('Path=/');
    expect(line).toMatch(/Max-Age=\d{1,3}(;|$)/);
    expect(line).not.toContain('Domain');
});

test('a success message shows once as a status, and the cookie is cleared', async () => {
    const app = makeApp();
    const cookie = flashPair(await request(app, 'POST', '/set?type=success&text=Saved.'));
    const first = await request(app, 'GET', '/show', cookie);
    const body = await first.text();
    expect(body).toContain(flashHtml('success', 'Saved.'));
    expect(first.headers.getSetCookie().join('\n')).toMatch(/__Host-flash=;.*Max-Age=0/);

    // A browser that obeys the deletion sends no cookie, so the message is gone.
    expect(await (await request(app, 'GET', '/show')).text()).not.toContain('class="flash');
});

test('an error message shows as an alert', async () => {
    const app = makeApp();
    const cookie = flashPair(await request(app, 'POST', '/set?type=error&text=Failed.'));
    expect(await (await request(app, 'GET', '/show', cookie)).text()).toContain(flashHtml('error', 'Failed.'));
});

test('message text is escaped', async () => {
    const app = makeApp();
    const text = encodeURIComponent('<script>alert(1)</script> & "x"');
    const cookie = flashPair(await request(app, 'POST', `/set?type=success&text=${text}`));
    const body = await (await request(app, 'GET', '/show', cookie)).text();
    expect(body).toContain('&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;x&quot;');
    expect(body).not.toContain('<script>alert');
});

test.each([
    ['text that is not JSON', 'not-json'],
    ['JSON that is not an object', '5'],
    ['an unknown type', encodeURIComponent('{"type":"warning","text":"Hi"}')],
    ['a text that is not a string', encodeURIComponent('{"type":"success","text":["Hi"]}')],
    ['an empty text', encodeURIComponent('{"type":"success","text":""}')],
    ['a text that is too long', encodeURIComponent(JSON.stringify({ type: 'success', text: 'a'.repeat(500) }))],
])('a cookie with %s shows nothing', async (name, value) => {
    const response = await request(makeApp(), 'GET', '/show', `__Host-flash=${value}`);
    expect(response.status).toBe(200);
    expect(await response.text()).not.toContain('class="flash');
});

test('flashNow shows a message on the page of the same request, with no cookie', async () => {
    const response = await request(makeApp(), 'GET', '/now');
    expect(await response.text()).toContain(flashHtml('success', 'Right now.'));
    expect(flashPair(response)).toBeUndefined();
});

test('flashNow replaces a message from the cookie, and the cookie is still cleared', async () => {
    const app = makeApp();
    const cookie = flashPair(await request(app, 'POST', '/set?type=error&text=Old.'));
    const response = await request(app, 'GET', '/now', cookie);
    const body = await response.text();
    expect(body).toContain(flashHtml('success', 'Right now.'));
    expect(body).not.toContain('Old.');
    expect(response.headers.getSetCookie().join('\n')).toMatch(/__Host-flash=;.*Max-Age=0/);
});

test.each([
    ['an unknown type', 'warning', 'Hi'],
    ['an empty text', 'success', ''],
])('setFlash and flashNow refuse %s', (name, type, text) => {
    const c = { set() {} };
    expect(() => flashNow(c, type, text)).toThrow(/Flash type must be/);
    expect(() => setFlash(c, type, text)).toThrow(/Flash type must be/);
});

test('setFlash keeps the first 200 characters of a longer text', async () => {
    const app = makeApp();
    const cookie = flashPair(await request(app, 'POST', `/set?type=success&text=${'a'.repeat(500)}`));
    const body = await (await request(app, 'GET', '/show', cookie)).text();
    expect(body).toContain(flashHtml('success', 'a'.repeat(200)));
    expect(body).not.toContain('a'.repeat(201));
});

test('redirectWithError redirects with a 303 and shows the message once as an alert', async () => {
    const app = makeApp();
    const refused = await request(app, 'POST', '/refuse');
    expect(refused.status).toBe(303);
    expect(refused.headers.get('Location')).toBe('/show');
    const shown = await request(app, 'GET', '/show', flashPair(refused));
    expect(await shown.text()).toContain(flashHtml('error', 'Not allowed.'));
    expect(shown.headers.getSetCookie().join('\n')).toMatch(/__Host-flash=;.*Max-Age=0/);
});
