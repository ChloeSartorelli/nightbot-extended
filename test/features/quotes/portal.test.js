import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ADMIN_ORIGIN, expectFieldError, flashHtml, followRedirect, get, inputTag, makePortalEnv, post, send, signIn } from '../../helpers/portal.js';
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

const rowCount = (body) => body.split('<tr data-inline-row').length - 1;

test('a user with no role in the community gets a 404 for every quotes page', async () => {
    const { env } = await setup();
    await addQuote(env.DB, 'main', '"secret quote" - Aly', null);
    const other = await signIn(env, { roles: { other: 'admin' } });
    const nobody = await signIn(env, {});
    for (const who of [other, nobody]) {
        for (const path of [BASE, `${BASE}/1/edit`, `${BASE}/1/row`, `${BASE}/1/edit-row`]) {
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

test('the list shows number, text, author, date, an Edit link, and a Delete button', async () => {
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
    expect(body).not.toContain('not mine');
});

test('the list links to the Setup and Usage pages of quotes', async () => {
    const { env, cookie } = await setup();
    const { body } = await get(env, BASE, { cookie });
    expect(body).toMatch(/<a\b[^>]*href="\/c\/main\/features\/quotes\/setup"[^>]*>Set up in Nightbot/);
    expect(body).toMatch(/<a\b[^>]*href="\/c\/main\/features\/quotes\/usage"[^>]*>Usage in chat/);
    // The links come under the heading.
    expect(body.indexOf('Set up in Nightbot')).toBeGreaterThan(body.indexOf('</h1>'));
});

test('the list has a breadcrumb of the community and Quotes, and no Back link', async () => {
    const { env, cookie } = await setup();
    await addQuote(env.DB, 'main', 'one', null);
    const { body } = await get(env, BASE, { cookie });
    expect(body).toContain('<nav aria-label="Breadcrumb" class="breadcrumbs"><ol><li><a href="/c/main">Name of main</a></li><li aria-current="page">Quotes</li></ol></nav>');
    expect(body.indexOf('class="breadcrumbs"')).toBeLessThan(body.indexOf('<h1>'));
    expect(body).not.toContain('Back to');
});

test('the edit page has a breadcrumb that links to the list with the search and page, and no Back link', async () => {
    const { env, cookie } = await setup();
    await addMany(env, 'main', 2, 'match');
    const { body } = await get(env, `${BASE}/2/edit?q=match&page=2`, { cookie });
    expect(body).toContain(`<li><a href="/c/main">Name of main</a></li><li><a href="${BASE}?q=match&amp;page=2">Quotes</a></li><li aria-current="page">Edit quote #2</li>`);
    expect(body).not.toContain('Back to');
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

test('a quote that does not exist is a 404 on the edit page, the row pages, and on saving an edit', async () => {
    const { env, cookie } = await setup();
    for (const action of ['edit', 'row', 'edit-row']) {
        expect((await get(env, `${BASE}/1/${action}`, { cookie })).response.status, action).toBe(404);
    }
    expect((await post(env, `${BASE}/1/edit`, { cookie, form: { text: 'x' } })).response.status).toBe(404);
    expect((await get(env, `${BASE}/0/edit`, { cookie })).response.status).toBe(404);
});

test('there is no delete page, and deleting happens only on POST', async () => {
    const { env, cookie } = await setup();
    await addQuote(env.DB, 'main', '"doomed" - Aly', null);
    expect((await get(env, `${BASE}/1/delete`, { cookie })).response.status).toBe(405);
    expect((await getQuote(env.DB, 'main', 1)).text).toBe('"doomed" - Aly');

    const { response } = await post(env, `${BASE}/1/delete`, { cookie });
    expect(response.status).toBe(303);
    expect(response.headers.get('Location')).toBe(BASE);
    expect(await getQuote(env.DB, 'main', 1)).toBe(null);
});

test('each row has a delete dialog that names the quote and posts to its delete URL with the search and page', async () => {
    const { env, cookie } = await setup();
    await addQuote(env.DB, 'main', '"doomed" - Aly', null);
    await addQuote(env.DB, 'main', 'second', null);
    const { body } = await get(env, `${BASE}?q=o&page=1`, { cookie });
    expect(body.match(/<dialog\b/g).length).toBe(2);
    for (const num of [1, 2]) {
        const id = `delete-quote-${num}`;
        expect(body).toMatch(new RegExp(`<button[^>]*commandfor="${id}"[^>]*command="show-modal"[^>]*>Delete<span class="visually-hidden"> quote ${num}</span>`));
        const start = body.indexOf(`<dialog id="${id}"`);
        const dialog = body.slice(start, body.indexOf('</dialog>', start));
        expect(dialog).toContain(`>Delete quote #${num}?</h2>`);
        expect(dialog).toContain('This cannot be undone.');
        expect(dialog).toContain(`action="${BASE}/${num}/delete"`);
        expect(dialog).toContain('name="q" value="o"');
        expect(dialog).toContain('name="page" value="1"');
        // Cancel has focus when the dialog opens, so Enter does not delete by mistake.
        expect(dialog).toMatch(new RegExp(`<button[^>]*commandfor="${id}"[^>]*command="close"[^>]*autofocus`));
        // Delete is the first button of the form.
        expect(dialog.indexOf('type="submit"')).toBeLessThan(dialog.indexOf('command="close"'));
        expect(dialog).not.toContain('data-confirm');
    }
    expect(body).toContain('&quot;doomed&quot; - Aly</p>');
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

test('quote text with HTML is escaped in the list, the edit form, the edit row, the delete dialog, and error forms', async () => {
    const { env, cookie } = await setup();
    const evil = '<script>alert(1)</script>';
    await addQuote(env.DB, 'main', evil, '<b>Mallory</b>');
    const pages = [
        (await get(env, BASE, { cookie })).body,
        (await get(env, `${BASE}/1/edit`, { cookie })).body,
        (await get(env, `${BASE}/1/edit-row`, { cookie })).body,
        (await get(env, `${BASE}/1/row`, { cookie })).body,
        (await post(env, `${BASE}/1/edit`, { cookie, form: { text: `${evil}${'x'.repeat(300)}`, inline: '1' } })).body,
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
    for (const path of ['/', '/xyz', '/0/edit', '/0/row', '/0/edit-row', '/1/other', '/1/edit/extra', '/abc/edit', '/1', '/1234567890/edit', '/add/more', '/-1/edit']) {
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
    expect((await get(env, `${BASE}/1/delete`, { cookie })).response.status).toBe(405);
    expect((await post(env, `${BASE}/1/row`, { cookie, form: {} })).response.status).toBe(405);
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

test('the Edit link keeps the edit page as its address, and asks htmx for the edit row in place of its row', async () => {
    const { env, cookie } = await setup();
    await addMany(env, 'main', 2, 'match');
    const { body } = await get(env, `${BASE}?q=match&page=1`, { cookie });
    const link = /<a\b[^>]*data-edit-link[^>]*>/.exec(body)[0];
    expect(link).toContain(`href="${BASE}/1/edit?q=match"`);
    expect(link).toContain(`hx-get="${BASE}/1/edit-row?q=match"`);
    expect(link).toContain('hx-target="closest tr"');
    expect(link).toContain('hx-select="[data-inline-row]"');
    expect(link).toContain('hx-swap="outerHTML"');
});

test('the edit row route returns only a row, with an input that is in the form of the actions cell', async () => {
    const { env, cookie } = await setup();
    await addQuote(env.DB, 'main', '"old" - Amy', 'Amy');
    await addQuote(env.DB, 'main', 'other', 'Bob');
    const { response, body } = await get(env, `${BASE}/2/edit-row?q=o&page=3`, { cookie });
    expect(response.status).toBe(200);
    expect(body.startsWith('<tr')).toBe(true);
    expect(body).not.toContain('<html');
    expect(body.match(/<tr\b/g).length).toBe(1);
    expect(body).toContain('Quote #2</span>');
    expect(inputTag(body, 'quote-text-2')).toContain('form="quote-edit-2"');
    expect(inputTag(body, 'quote-text-2')).toContain('value="&quot;other&quot; - 2026"');
    expect(inputTag(body, 'quote-text-2')).toContain('aria-describedby="quote-text-hint-2"');
    expect(body).toContain('id="quote-text-hint-2"');
    expect(body).toMatch(/<form[^>]*id="quote-edit-2"[^>]*action="\/c\/main\/quotes\/2\/edit"/);
    expect(body).toContain('hx-post="/c/main/quotes/2/edit"');
    // The Save form and the Cancel button both ask htmx for a row.
    expect(body.match(/hx-select="\[data-inline-row\]"/g)).toHaveLength(2);
    expect(body).toContain('name="inline" value="1"');
    expect(body).toContain('name="q" value="o"');
    expect(body).toContain('name="page" value="3"');
    expect(body).toContain(`hx-get="${BASE}/2/row?q=o&amp;page=3"`);
    // Cancel is inside the Save form. It disables itself, not the "find button" target of the form.
    expect(body).toMatch(/<button[^>]*hx-get="[^"]*\/2\/row[^"]*"[^>]*hx-disabled-elt="this"/);
});

test('the row route returns only the normal row', async () => {
    const { env, cookie } = await setup();
    await addQuote(env.DB, 'main', 'Hello there', 'Amy');
    const { response, body } = await get(env, `${BASE}/1/row`, { cookie });
    expect(response.status).toBe(200);
    expect(body.startsWith('<tr')).toBe(true);
    expect(body.match(/<tr\b/g).length).toBe(1);
    expect(body).toContain('Hello there');
    expect(body).toContain('data-edit-link');
    expect(body).not.toContain('<html');
});

test('the row routes only show quotes of this community', async () => {
    const { env, cookie } = await setup();
    await addQuote(env.DB, 'other', 'not mine', null);
    for (const path of ['row', 'edit-row']) {
        expect((await get(env, `${BASE}/1/${path}`, { cookie })).response.status, path).toBe(404);
    }
});

test('an inline save returns the normal row and a message for the flash region, and changes the quote', async () => {
    const { env, cookie } = await setup();
    await addQuote(env.DB, 'main', 'old', 'Amy');
    const { response, body } = await post(env, `${BASE}/1/edit`, { cookie, form: { text: 'new text', inline: '1', q: '', page: '1' } });
    expect(response.status).toBe(200);
    expect(response.headers.get('Location')).toBe(null);
    expect(body.startsWith('<tr')).toBe(true);
    expect(body).toContain('&quot;new text&quot; - 2026');
    expect(body).toContain('data-edit-link');
    expect(body).toContain('<template><div hx-swap-oob="innerHTML:#flash-region">' + flashHtml('success', 'Quote #1 saved.') + '</div></template>');
    expect((await getQuote(env.DB, 'main', 1)).text).toBe('"new text" - 2026');
    // The message is not also kept for the next page.
    expect(response.headers.getSetCookie().some((line) => line.startsWith('__Host-flash=') && !/Max-Age=0/.test(line))).toBe(false);
});

test('an inline save with an error returns the edit row with the field error and the typed text, status 400', async () => {
    const { env, cookie } = await setup();
    await addQuote(env.DB, 'main', '"keep me" - Aly', null);
    const long = '<i>' + 'y'.repeat(301);
    const { response, body } = await post(env, `${BASE}/1/edit`, { cookie, form: { text: long, inline: '1' } });
    expect(response.status).toBe(400);
    expect(body.startsWith('<tr')).toBe(true);
    expect(body).toContain('class="error" id="quote-text-1_error"');
    expect(body).toContain('That quote is too long');
    expect(inputTag(body, 'quote-text-1')).toContain('aria-invalid="true"');
    expect(inputTag(body, 'quote-text-1')).toContain('aria-describedby="quote-text-1_error quote-text-hint-1"');
    expect(body).toContain('value="&lt;i&gt;yyy');
    expect(body).not.toContain('<i>');
    expect(body).not.toContain('hx-swap-oob');
    expect((await getQuote(env.DB, 'main', 1)).text).toBe('"keep me" - Aly');
});

test('an inline save of a quote that does not exist is a 404', async () => {
    const { env, cookie } = await setup();
    expect((await post(env, `${BASE}/1/edit`, { cookie, form: { text: 'x', inline: '1' } })).response.status).toBe(404);
});

test('a save with inline set to anything but 1 gets the normal redirect to the list', async () => {
    const { env, cookie } = await setup();
    await addQuote(env.DB, 'main', 'old', null);
    const { response } = await post(env, `${BASE}/1/edit`, { cookie, form: { text: 'new', inline: '0' } });
    expect(response.status).toBe(303);
    expect(response.headers.get('Location')).toBe(BASE);
});

// Quotes turned off for the community.
async function turnOff(env) {
    await env.DB.prepare('DELETE FROM community_features').run();
}

test('while quotes are off, the list opens read-only: a banner, the quotes, and no forms or buttons', async () => {
    const { env, cookie } = await setup();
    await addMany(env, 'main', 2);
    await turnOff(env);
    const { response, body } = await get(env, BASE, { cookie });
    expect(response.status).toBe(200);
    expect(body).toMatch(/<p class="banner">Quotes is off for this community\.[^]*You can still read the quotes\.<\/p>/);
    expect(body).toContain('quote 1');
    expect(body).toContain('quote 2');
    expect(rowCount(body)).toBe(2);
    expect(body).not.toContain('Add a quote');
    expect(body).not.toContain('action="/c/main/quotes/add"');
    expect(body).not.toContain('data-edit-link');
    expect(body).not.toContain('<dialog');
    expect(body).not.toContain('Actions');
    expect(body).toContain('aria-label="Search quotes"');
    expect(body).toContain('href="/c/main/features/quotes/setup"');
});

test('while quotes are on, the list has no off banner', async () => {
    const { env, cookie } = await setup();
    await addMany(env, 'main', 1);
    const { body } = await get(env, BASE, { cookie });
    expect(body).not.toContain('Quotes is off');
    expect(body).toContain('Add a quote');
});

test('while quotes are off, every page except the list is a 404 and nothing changes', async () => {
    const { env, cookie } = await setup();
    await addMany(env, 'main', 1);
    await turnOff(env);
    for (const path of [`${BASE}/1/edit`, `${BASE}/1/row`, `${BASE}/1/edit-row`]) {
        expect((await get(env, path, { cookie })).response.status, path).toBe(404);
    }
    for (const [path, form] of [[`${BASE}/add`, { text: 'x' }], [`${BASE}/1/edit`, { text: 'changed' }], [`${BASE}/1/delete`, {}]]) {
        expect((await post(env, path, { cookie, form })).response.status, path).toBe(404);
    }
    const stored = await listQuotes(env.DB, 'main');
    expect(stored.quotes.map((q) => q.text)).toEqual([expect.stringContaining('quote 1')]);
});
