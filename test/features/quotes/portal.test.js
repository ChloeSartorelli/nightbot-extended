import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ADMIN_ORIGIN, expectFieldError, flashHtml, followRedirect, get, makePortalEnv, post, send, signIn } from '../../helpers/portal.js';
import { createCommunity, enableFeature } from '../../helpers/communities.js';
import { addQuote, getQuote, listQuotes } from '../../../src/features/quotes/store.js';

const BASE = '/c/main/quotes';

// The clock is fixed, so the year that is added to a quote is known.
beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-06-15T00:00:00Z'));
});

afterEach(() => {
    vi.useRealTimers();
});

async function setup() {
    const env = makePortalEnv();
    await createCommunity(env.DB, 'main');
    await createCommunity(env.DB, 'other');
    await enableFeature(env.DB, 'main', 'quotes');
    const editor = await signIn(env, { name: 'Edie', roles: { main: 'editor' } });
    return { env, cookie: editor.cookie, editor };
}

async function addMany(env, communityId, count, prefix = 'quote') {
    for (let i = 1; i <= count; i++) {
        await addQuote(env.DB, communityId, `${prefix} ${i}`, 'Adder');
    }
}

const rowCount = (body) => body.split('<tr>').length - 2;

test('a user with no role in the community gets a 404 for every quotes page', async () => {
    const { env } = await setup();
    await addQuote(env.DB, 'main', '"secret quote" - Aly', null);
    const other = await signIn(env, { roles: { other: 'admin' } });
    const nobody = await signIn(env, {});
    for (const who of [other, nobody]) {
        for (const path of [BASE, `${BASE}/1/edit`, `${BASE}/1/delete`]) {
            expect((await get(env, path, { cookie: who.cookie })).response.status, path).toBe(404);
        }
        for (const [path, form] of [[`${BASE}/add`, { text: 'x' }], [`${BASE}/1/edit`, { text: 'x' }], [`${BASE}/1/delete`, {}]]) {
            expect((await post(env, path, { cookie: who.cookie, form })).response.status, path).toBe(404);
        }
    }
    const stored = await listQuotes(env.DB, 'main');
    expect(stored.quotes.map((q) => q.text)).toEqual(['"secret quote" - Aly']);
});

test('signed-out visitors are sent to the home page', async () => {
    const { env } = await setup();
    expect((await get(env, BASE)).response.status).toBe(303);
});

test('owners, admins, and editors can all open the list', async () => {
    const { env } = await setup();
    for (const options of [{ owner: true }, { roles: { main: 'admin' } }, { roles: { main: 'editor' } }]) {
        const who = await signIn(env, options);
        expect((await get(env, BASE, { cookie: who.cookie })).response.status).toBe(200);
    }
});

test('the list shows number, text, author, date, and Edit and Delete links', async () => {
    const { env, cookie } = await setup();
    await addQuote(env.DB, 'main', 'Hello there', 'Amy');
    await addQuote(env.DB, 'other', 'not mine', 'Bob');
    const { response, body } = await get(env, BASE, { cookie });
    expect(response.status).toBe(200);
    expect(body).toContain('Hello there');
    expect(body).toContain('Amy');
    expect(body).toContain('<title>Quotes in Name of main - Nightbot Extended</title>');
    expect(body).toContain('Edit<span class="visually-hidden"> quote 1</span>');
    expect(body).toContain('Delete<span class="visually-hidden"> quote 1</span>');
    expect(body).toContain('role="search"');
    expect(body).toMatch(/<td>1<\/td>/);
    expect(body).toMatch(/<td>\d{4}-\d{2}-\d{2}<\/td>/);
    expect(body).toContain(`href="${BASE}/1/edit"`);
    expect(body).toContain(`href="${BASE}/1/delete"`);
    expect(body).not.toContain('not mine');
});

test('the list links to the Setup and Usage pages of quotes', async () => {
    const { env, cookie } = await setup();
    const { body } = await get(env, BASE, { cookie });
    expect(body).toMatch(/<a\b[^>]*href="\/c\/main\/features\/quotes\/setup"/);
    expect(body).toMatch(/<a\b[^>]*href="\/c\/main\/features\/quotes\/usage"/);
});

test('an empty list says so', async () => {
    const { env, cookie } = await setup();
    expect((await get(env, BASE, { cookie })).body).toContain('No quotes yet.');
});

test('the list shows 50 quotes a page, with Previous and Next links', async () => {
    const { env, cookie } = await setup();
    await addMany(env, 'main', 120);

    const first = (await get(env, BASE, { cookie })).body;
    expect(rowCount(first)).toBe(50);
    expect(first).toContain(`href="${BASE}?page=2">Next</a>`);
    expect(first).not.toContain('Previous');

    const second = (await get(env, `${BASE}?page=2`, { cookie })).body;
    expect(rowCount(second)).toBe(50);
    expect(second).toContain('quote 51');
    expect(second).toContain(`href="${BASE}">Previous</a>`);
    expect(second).toContain(`href="${BASE}?page=3">Next</a>`);

    const third = (await get(env, `${BASE}?page=3`, { cookie })).body;
    expect(rowCount(third)).toBe(20);
    expect(third).not.toContain('Next');
    expect(third).toContain(`href="${BASE}?page=2">Previous</a>`);
});

test('a search shows only matches, keeps the text in the box, and has a Clear link', async () => {
    const { env, cookie } = await setup();
    await addQuote(env.DB, 'main', 'Hello World', null);
    await addQuote(env.DB, 'main', 'goodbye', null);
    const { body } = await get(env, `${BASE}?q=HELLO`, { cookie });
    expect(body).toContain('Hello World');
    expect(body).not.toContain('goodbye');
    expect(body).toContain('value="HELLO"');
    expect(body).toContain(`href="${BASE}">Clear</a>`);
});

test('a search with no matches says so', async () => {
    const { env, cookie } = await setup();
    await addQuote(env.DB, 'main', 'one', null);
    expect((await get(env, `${BASE}?q=zzz`, { cookie })).body).toContain('No quotes match your search.');
});

test('paging links keep the search', async () => {
    const { env, cookie } = await setup();
    await addMany(env, 'main', 60, 'match');
    const { body } = await get(env, `${BASE}?q=match`, { cookie });
    expect(body).toContain(`href="${BASE}?q=match&amp;page=2">Next</a>`);
});

test('adding a quote saves it with the signed-in user as author, then redirects to the list', async () => {
    const { env, cookie } = await setup();
    const { response } = await post(env, `${BASE}/add`, { cookie, form: { text: '"A new quote" - Aly', added_by: 'Mallory' } });
    expect(response.status).toBe(303);
    expect(response.headers.get('Location')).toBe(BASE);
    const stored = await getQuote(env.DB, 'main', 1);
    expect(stored.text).toBe('"A new quote" - Aly');
    expect(stored.addedBy).toBe('Edie');
});

test('adding a quote saves the formatted text', async () => {
    const { env, cookie } = await setup();
    await post(env, `${BASE}/add`, { cookie, form: { text: 'A new quote' } });
    expect((await getQuote(env.DB, 'main', 1)).text).toBe('"A new quote" - 2026');
});

test('the list shows who added each quote', async () => {
    const { env, cookie } = await setup();
    await addQuote(env.DB, 'main', 'one', 'Amy');
    const { body } = await get(env, BASE, { cookie });
    expect(body).toContain('<td>Amy</td>');
});

test('the quote forms show how quotes are formatted, and the input points to that hint', async () => {
    const { env, cookie } = await setup();
    await addQuote(env.DB, 'main', 'one', 'Amy');
    for (const path of [BASE, `${BASE}/1/edit`]) {
        const { body } = await get(env, path, { cookie });
        expect(body, path).toContain('id="quote-text-hint"');
        expect(body, path).toContain('For example, Kia ora is saved as &quot;Kia ora&quot; - 2026.');
        expect(body, path).toMatch(/<input[^>]*id="quote-text"[^>]*aria-describedby="[^"]*quote-text-hint/);
    }
});

test('saving the edit form without changing it leaves the stored text as it was', async () => {
    const { env, cookie } = await setup();
    for (const text of ['plain', '"whole"', '"with attribution" - Aly', '"unfinished']) {
        await addQuote(env.DB, 'main', text, null);
    }
    for (let num = 1; num <= 4; num++) {
        const before = (await getQuote(env.DB, 'main', num)).text;
        const page = await get(env, `${BASE}/${num}/edit`, { cookie });
        const shown = /<input[^>]*name="text"[^>]*value="([^"]*)"/.exec(page.body)[1]
            .replaceAll('&quot;', '"').replaceAll('&amp;', '&');
        const { response } = await post(env, `${BASE}/${num}/edit`, { cookie, form: { text: shown } });
        expect(response.status, before).toBe(303);
        expect((await getQuote(env.DB, 'main', num)).text, before).toBe(before);
    }
});

test('adding an empty quote shows the error summary and the field error', async () => {
    const { env, cookie } = await setup();
    const { response, body } = await post(env, `${BASE}/add`, { cookie, form: { text: '   ' } });
    expect(response.status).toBe(400);
    expectFieldError(body, { inputId: 'quote-text', label: 'Quote', message: 'The quote cannot be empty.' });
    expect((await listQuotes(env.DB, 'main')).quotes.length).toBe(0);
});

test('adding a quote that is too long shows the error and keeps the text', async () => {
    const { env, cookie } = await setup();
    const long = 'x'.repeat(301);
    const { response, body } = await post(env, `${BASE}/add`, { cookie, form: { text: long } });
    expect(response.status).toBe(400);
    expectFieldError(body, { inputId: 'quote-text', label: 'Quote', message: 'That quote is too long (max 300 characters, including any quotation marks and year that are added).' });
    expect(body).toContain(`value="${long}"`);
    expect((await listQuotes(env.DB, 'main')).quotes.length).toBe(0);
});

test('the edit page shows the current text, and saving changes it but not the number', async () => {
    const { env, cookie } = await setup();
    await addQuote(env.DB, 'main', '"old text" - Amy', 'Amy');
    const page = await get(env, `${BASE}/1/edit`, { cookie });
    expect(page.response.status).toBe(200);
    expect(page.body).toContain('value="&quot;old text&quot; - Amy"');

    const { response } = await post(env, `${BASE}/1/edit`, { cookie, form: { text: 'new  text' } });
    expect(response.status).toBe(303);
    expect(response.headers.get('Location')).toBe(BASE);
    const stored = await getQuote(env.DB, 'main', 1);
    expect([stored.num, stored.text, stored.addedBy]).toEqual([1, '"new text" - 2026', 'Amy']);
});

test('an empty edit shows an error and changes nothing', async () => {
    const { env, cookie } = await setup();
    await addQuote(env.DB, 'main', '"keep me" - Aly', null);
    const { response, body } = await post(env, `${BASE}/1/edit`, { cookie, form: { text: '' } });
    expect(response.status).toBe(400);
    expectFieldError(body, { inputId: 'quote-text', label: 'Quote', message: 'The quote cannot be empty.' });
    expect((await getQuote(env.DB, 'main', 1)).text).toBe('"keep me" - Aly');
});

test('an edit that is too long shows the error with the entered text', async () => {
    const { env, cookie } = await setup();
    await addQuote(env.DB, 'main', '"keep me" - Aly', null);
    const long = 'y'.repeat(301);
    const { response, body } = await post(env, `${BASE}/1/edit`, { cookie, form: { text: long } });
    expect(response.status).toBe(400);
    expectFieldError(body, { inputId: 'quote-text', label: 'Quote', message: 'That quote is too long (max 300 characters, including any quotation marks and year that are added).' });
    expect(body).toContain(`value="${long}"`);
    expect((await getQuote(env.DB, 'main', 1)).text).toBe('"keep me" - Aly');
});

test('the quote forms have no error markup when there is no error', async () => {
    const { env, cookie } = await setup();
    await addQuote(env.DB, 'main', 'fine', null);
    for (const path of [BASE, `${BASE}/1/edit`]) {
        const { body } = await get(env, path, { cookie });
        expect(body, path).toContain('id="quote-text"');
        expect(body, path).not.toContain('aria-invalid');
        expect(body, path).not.toContain('form-error');
    }
});

test('a quote that does not exist is a 404 on the edit and delete pages, and on saving an edit', async () => {
    const { env, cookie } = await setup();
    for (const action of ['edit', 'delete']) {
        expect((await get(env, `${BASE}/1/${action}`, { cookie })).response.status, action).toBe(404);
    }
    expect((await post(env, `${BASE}/1/edit`, { cookie, form: { text: 'x' } })).response.status).toBe(404);
    expect((await get(env, `${BASE}/0/edit`, { cookie })).response.status).toBe(404);
});

test('the delete page asks first, and deleting happens only on POST', async () => {
    const { env, cookie } = await setup();
    await addQuote(env.DB, 'main', '"doomed" - Aly', null);
    const confirm = await get(env, `${BASE}/1/delete`, { cookie });
    expect(confirm.response.status).toBe(200);
    expect(confirm.body).toContain('doomed');
    expect(confirm.body).toContain(`action="${BASE}/1/delete"`);
    expect((await getQuote(env.DB, 'main', 1)).text).toBe('"doomed" - Aly');

    const { response } = await post(env, `${BASE}/1/delete`, { cookie });
    expect(response.status).toBe(303);
    expect(response.headers.get('Location')).toBe(BASE);
    expect(await getQuote(env.DB, 'main', 1)).toBe(null);
});

test('the search and page are kept through edit and delete', async () => {
    const { env, cookie } = await setup();
    await addMany(env, 'main', 3, 'match');

    const edit = await get(env, `${BASE}/2/edit?q=match&page=2`, { cookie });
    expect(edit.body).toContain('name="q" value="match"');
    expect(edit.body).toContain('name="page" value="2"');
    expect(edit.body).toContain(`href="${BASE}?q=match&amp;page=2"`);

    const saved = await post(env, `${BASE}/2/edit`, { cookie, form: { text: 'changed', q: 'match', page: '2' } });
    expect(saved.response.headers.get('Location')).toBe(`${BASE}?q=match&page=2`);

    const confirm = await get(env, `${BASE}/3/delete?q=match&page=2`, { cookie });
    expect(confirm.body).toContain('name="q" value="match"');
    const deleted = await post(env, `${BASE}/3/delete`, { cookie, form: { q: 'match', page: '2' } });
    expect(deleted.response.headers.get('Location')).toBe(`${BASE}?q=match&page=2`);
});

test('the return address is built from the search and page only, so it cannot point elsewhere', async () => {
    const { env, cookie } = await setup();
    await addQuote(env.DB, 'main', 'one', null);
    const { response } = await post(env, `${BASE}/1/edit`, { cookie, form: { text: 'x', q: 'https://evil.test/&page=5', page: '//evil.test' } });
    const location = response.headers.get('Location');
    expect(location.startsWith(`${BASE}?q=`)).toBe(true);
    expect(new URL(location, ADMIN_ORIGIN).origin).toBe(ADMIN_ORIGIN);
    expect(location).not.toContain('page=5');
});

test('quote text with HTML is escaped in the list, the edit form, the delete page, and error forms', async () => {
    const { env, cookie } = await setup();
    const evil = '<script>alert(1)</script>';
    await addQuote(env.DB, 'main', evil, '<b>Mallory</b>');
    const pages = [
        (await get(env, BASE, { cookie })).body,
        (await get(env, `${BASE}/1/edit`, { cookie })).body,
        (await get(env, `${BASE}/1/delete`, { cookie })).body,
        (await post(env, `${BASE}/add`, { cookie, form: { text: `${evil}${'x'.repeat(300)}` } })).body,
        (await get(env, `${BASE}?q=${encodeURIComponent(evil)}`, { cookie })).body,
    ];
    for (const body of pages) {
        expect(body).not.toContain('<script>alert');
        expect(body).not.toContain('<b>Mallory');
    }
    expect(pages[0]).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(pages[0]).toContain('&lt;b&gt;Mallory&lt;/b&gt;');
});

test('a double quote in quote text or in the search cannot break out of an attribute value', async () => {
    const { env, cookie } = await setup();
    const evil = '"x" onfocus="alert(1)';
    await addQuote(env.DB, 'main', evil, null);
    const pages = [
        (await get(env, `${BASE}/1/edit`, { cookie })).body,
        (await get(env, `${BASE}?q=${encodeURIComponent(evil)}`, { cookie })).body,
    ];
    for (const body of pages) {
        expect(body).toContain('value="&quot;x&quot; onfocus=&quot;alert(1)"');
        expect(body).not.toContain('" onfocus=');
    }
});

test('posting a delete for a number of 0 is a 404', async () => {
    const { env, cookie } = await setup();
    expect((await post(env, `${BASE}/0/delete`, { cookie })).response.status).toBe(404);
});

test('posting a delete for a quote that does not exist goes back to the list and changes nothing', async () => {
    const { env, cookie } = await setup();
    await addQuote(env.DB, 'main', 'one', null);
    const { response } = await post(env, `${BASE}/99/delete`, { cookie });
    expect(response.status).toBe(303);
    expect(response.headers.get('Location')).toBe(BASE);
    expect((await listQuotes(env.DB, 'main')).quotes.length).toBe(1);
});

test.each([['abc'], ['0'], ['100001']])('the page number %j shows page 1', async (page) => {
    const { env, cookie } = await setup();
    await addMany(env, 'main', 3);
    const { response, body } = await get(env, `${BASE}?page=${page}`, { cookie });
    expect(response.status).toBe(200);
    expect(rowCount(body)).toBe(3);
    expect(body).not.toContain('Previous');
});

test('a search of 200 characters is cut to 100 in the search box', async () => {
    const { env, cookie } = await setup();
    const { body } = await get(env, `${BASE}?q=${'q'.repeat(200)}`, { cookie });
    expect(body).toContain(`value="${'q'.repeat(100)}"`);
    expect(body).not.toContain('q'.repeat(101));
});

test('unknown paths under quotes are a 404', async () => {
    const { env, cookie } = await setup();
    await addQuote(env.DB, 'main', 'one', null);
    for (const path of ['/', '/xyz', '/0/edit', '/0/delete', '/1/other', '/1/edit/extra', '/abc/edit', '/1', '/1234567890/edit', '/add/more', '/-1/edit']) {
        expect((await get(env, `${BASE}${path}`, { cookie })).response.status, path).toBe(404);
    }
});

test('wrong methods are a 405', async () => {
    const { env, cookie } = await setup();
    const list = await post(env, BASE, { cookie, form: {} });
    expect(list.response.status).toBe(405);
    expect(list.response.headers.get('Allow')).toBe('GET, HEAD');
    const add = await get(env, `${BASE}/add`, { cookie });
    expect(add.response.status).toBe(405);
    expect(add.response.headers.get('Allow')).toBe('POST');
    expect((await send(env, 'PUT', `${BASE}/1/edit`, { cookie, headers: { Origin: ADMIN_ORIGIN } })).response.status).toBe(405);
});

test('adding, editing, and deleting a quote each show a message on the list, once', async () => {
    const { env, cookie } = await setup();
    const added = await followRedirect(env, cookie, await post(env, `${BASE}/add`, { cookie, form: { text: 'First' } }));
    expect(added.body).toContain(flashHtml('success', 'Quote #1 added.'));
    expect((await get(env, BASE, { cookie })).body).not.toContain('class="flash');

    const saved = await followRedirect(env, cookie, await post(env, `${BASE}/1/edit`, { cookie, form: { text: 'Changed' } }));
    expect(saved.body).toContain(flashHtml('success', 'Quote #1 saved.'));

    const deleted = await followRedirect(env, cookie, await post(env, `${BASE}/1/delete`, { cookie }));
    expect(deleted.body).toContain(flashHtml('success', 'Quote #1 deleted.'));
    expect((await get(env, BASE, { cookie })).body).not.toContain('class="flash');
});

test('deleting a quote that is already gone shows an error message on the list', async () => {
    const { env, cookie } = await setup();
    const deleted = await followRedirect(env, cookie, await post(env, `${BASE}/99/delete`, { cookie }));
    expect(deleted.body).toContain(flashHtml('error', 'Quote #99 does not exist. It may already be deleted.'));
    expect(deleted.body).not.toContain('class="flash success"');
});

test('a refused add or edit has an alert and no flash message', async () => {
    const { env, cookie } = await setup();
    await addQuote(env.DB, 'main', 'one', null);
    for (const path of [`${BASE}/add`, `${BASE}/1/edit`]) {
        const { response, body } = await post(env, path, { cookie, form: { text: ' ' } });
        expect(response.status, path).toBe(400);
        expect(body, path).toContain('role="alert"');
        expect(body, path).not.toContain('class="flash');
    }
});
