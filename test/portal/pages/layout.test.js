import { describe, expect, test, vi } from 'vitest';
import { Hono } from 'hono';
import { flashNow, setFlash } from '../../../src/portal/flash.js';
import { Form, breadcrumbs, errorSummary, fieldAttributes, fieldError, fieldErrorMessage, flashOutOfBand, roleLabel, serverErrorPage } from '../../../src/portal/pages/layout.jsx';
import { flashHtml, get, htmxConfigFrom, makePortalEnv, post, signIn } from '../../helpers/portal.js';
import { createCommunity } from '../../helpers/communities.js';
import { saveClipAccount } from '../../../src/features/clip/store.js';
import { CHANNELS_WARNING_AT, CLIP_ACCOUNTS_PER_RUN, CLIP_ACCOUNTS_WARNING_AT, MAX_CHANNELS_PER_RUN } from '../../../src/limits.js';

const BANNER = 'OWNER_IDS is no longer needed. Delete the OWNER_IDS secret.';

test('owners see the OWNER_IDS banner at the top of the main content while OWNER_IDS is set', async () => {
    const env = makePortalEnv({ OWNER_IDS: 'twitch:1' });
    await createCommunity(env.DB, 'main');
    const owner = await signIn(env, { owner: true });
    for (const path of ['/', '/communities', '/account', '/c/main', '/nowhere']) {
        const { body } = await get(env, path, { cookie: owner.cookie });
        const banner = body.indexOf(`<p class="banner">${BANNER}</p>`);
        expect(banner, path).toBeGreaterThan(body.indexOf('<main'));
        expect(banner, path).toBeLessThan(body.indexOf('<h1'));
    }
});

test('the OWNER_IDS banner is hidden when OWNER_IDS is empty, and from people who are not owners', async () => {
    const empty = makePortalEnv({ OWNER_IDS: '  ' });
    const owner = await signIn(empty, { owner: true });
    expect((await get(empty, '/', { cookie: owner.cookie })).body).not.toContain('OWNER_IDS');

    const env = makePortalEnv({ OWNER_IDS: 'twitch:1' });
    await createCommunity(env.DB, 'main');
    const editor = await signIn(env, { roles: { main: 'editor' } });
    expect((await get(env, '/c/main', { cookie: editor.cookie })).body).not.toContain('OWNER_IDS');
    expect((await get(env, '/')).body).not.toContain('OWNER_IDS');
});

test('the OWNER_IDS banner is hidden when OWNER_IDS is not set at all', async () => {
    const env = makePortalEnv();
    delete env.OWNER_IDS;
    const owner = await signIn(env, { owner: true });
    expect((await get(env, '/', { cookie: owner.cookie })).body).not.toContain('OWNER_IDS');
});

test('only owners see the owner links, and the header shows the names and a sign-out button', async () => {
    const env = makePortalEnv();
    await createCommunity(env.DB, 'a');
    const admin = await signIn(env, { name: 'Night', roles: { a: 'admin' } });
    const { body } = await get(env, '/c/a', { cookie: admin.cookie });
    expect(body).not.toContain('href="/owners"');
    expect(body).not.toContain('href="/communities"');
    expect(body).toContain('Night');
    expect(body).toContain('action="/logout"');
});

test('an error response has "Error: " in the title, and the error summary is an alert', async () => {
    const env = makePortalEnv();
    const owner = await signIn(env, { owner: true });
    const { body } = await post(env, '/communities/create', { cookie: owner.cookie, form: { name: ' ' } });
    expect(body).toContain('<title>Error: Communities - Nightbot Extended</title>');
    expect(body).toContain('<div class="error-summary" id="form-error" role="alert" tabindex="-1">');
    const ok = await get(env, '/communities', { cookie: owner.cookie });
    expect(ok.body).toContain('<title>Communities - Nightbot Extended</title>');
});

test('a forbidden page has "Error: " in the title', async () => {
    const env = makePortalEnv();
    const admin = await signIn(env, {});
    const { response, body } = await get(env, '/communities', { cookie: admin.cookie });
    expect(response.status).toBe(403);
    expect(body).toMatch(/<title>Error: [^<]*<\/title>/);
});

test('table action columns have a hidden header, and wide tables scroll in a box', async () => {
    const env = makePortalEnv();
    await createCommunity(env.DB, 'a');
    const owner = await signIn(env, { owner: true });
    const { body } = await get(env, '/owners', { cookie: owner.cookie });
    expect(body).toContain('<div class="table-wrap">');
    expect(body).toContain('<th><span class="visually-hidden">Actions</span></th>');
});

test('pages boost links and forms with htmx, and load the htmx settings', async () => {
    const { body } = await get(makePortalEnv(), '/');
    expect(body).toContain('<body hx-boost="true">');
    const config = htmxConfigFrom(body);
    expect(config).toMatchObject({ includeIndicatorStyles: false, allowEval: false, allowScriptTags: false, selfRequestsOnly: true });
    // Error responses are swapped in.
    const handled = (status) => config.responseHandling.find((rule) => new RegExp(rule.code).test(String(status)));
    expect(handled(422).swap).toBe(true);
    expect(handled(500).swap).toBe(true);
    expect(handled(204).swap).toBe(false);
});

test('the flash message can take focus', async () => {
    const env = makePortalEnv();
    const { cookie } = await signIn(env, { owner: true });
    const flash = `__Host-flash=${encodeURIComponent(JSON.stringify({ type: 'success', text: 'Saved.' }))}`;
    const { body } = await get(env, '/account', { cookie: `${cookie}; ${flash}` });
    expect(body).toContain('<div class="flash success" role="status" tabindex="-1">Saved.</div>');
});

test('links that start sign-in or leave the portal are not boosted', async () => {
    const env = makePortalEnv();
    const home = await get(env, '/');
    expect(home.body).toMatch(/<a [^>]*href="\/login\/twitch"[^>]*hx-boost="false"/);

    const { cookie } = await signIn(env, { owner: true });
    const account = await get(env, '/account', { cookie });
    expect(account.body).toMatch(/<a [^>]*href="\/account\/link\/discord"[^>]*hx-boost="false"/);
});

test('the 500 page shows an error message and hides any success message set by the failed request', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const app = new Hono();
    app.get('/', (c) => {
        flashNow(c, 'success', 'Secret rotated.');
        throw new Error('render failed');
    });
    app.onError((error, c) => serverErrorPage(c));
    const response = await app.fetch(new Request('https://admin.example.com/'), { OWNER_IDS: '' });
    const body = await response.text();
    expect(response.status).toBe(500);
    expect(body).toContain(flashHtml('error', 'Something went wrong. If you were saving a change, check whether it was saved, then try again.'));
    expect(body).not.toContain('Secret rotated.');
});

test('the 500 page deletes the flash cookie set by the failed request', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const app = new Hono();
    app.post('/', (c) => {
        setFlash(c, 'success', 'Secret rotated.');
        throw new Error('render failed');
    });
    app.onError((error, c) => serverErrorPage(c));
    const response = await app.fetch(new Request('https://admin.example.com/', { method: 'POST' }), { OWNER_IDS: '' });
    expect(response.status).toBe(500);
    const flashCookies = response.headers.getSetCookie().filter((line) => line.startsWith('__Host-flash='));
    // The failed request set a value first. A browser obeys the last line, which deletes the cookie.
    expect(flashCookies.at(-1)).toMatch(/^__Host-flash=;.*Max-Age=0/);
});

test('the 500 page falls back to plain text when the layout cannot render', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const app = new Hono();
    app.get('/', () => {
        throw new Error('render failed');
    });
    // The layout reads OWNER_IDS from the environment, so it throws when there is none.
    app.onError((error, c) => serverErrorPage(c));
    const response = await app.fetch(new Request('https://admin.example.com/'), undefined);
    expect(response.status).toBe(500);
    expect(await response.text()).toBe('Something went wrong.');
    // The log holds the error name and message only, never the error object or its stack.
    expect(consoleError).toHaveBeenCalledTimes(1);
    const [message, context] = consoleError.mock.calls[0];
    expect(message).toBe('Error page failed');
    expect(context).toEqual({ name: 'TypeError', message: expect.any(String) });
});

describe('field error helpers', () => {
    const errors = [
        fieldError('quote-text', 'Quote', 'The quote cannot be empty.'),
        fieldError('by', 'Added <by>', 'Too "long".'),
    ];

    test('errorSummary says what to fix and links each message to its input, escaped', () => {
        const html = String(errorSummary(errors));
        expect(html).toContain('<div class="error-summary" id="form-error" role="alert" tabindex="-1">');
        expect(html).toContain('<p>Fix these errors and try again:</p>');
        expect(html).toContain('<li><a href="#quote-text">Quote: The quote cannot be empty.</a></li>');
        expect(html).toContain('<li><a href="#by">Added &lt;by&gt;: Too &quot;long&quot;.</a></li>');
    });

    test('errorSummary is empty when there are no errors', () => {
        expect(errorSummary([])).toBe(null);
    });

    test('fieldErrorMessage shows the message of that input only', () => {
        expect(String(fieldErrorMessage(errors, 'quote-text'))).toBe('<p class="error" id="quote-text_error">The quote cannot be empty.</p>');
        expect(fieldErrorMessage(errors, 'other')).toBe(null);
        expect(fieldErrorMessage([], 'quote-text')).toBe(null);
    });

    test('fieldAttributes gives the id, and the error and hint links when there is an error', () => {
        expect(fieldAttributes(errors, 'quote-text')).toEqual({
            id: 'quote-text',
            'aria-invalid': 'true',
            'aria-describedby': 'quote-text_error',
        });
        expect(fieldAttributes(errors, 'quote-text', 'hint')['aria-describedby']).toBe('quote-text_error hint');
    });

    test('fieldAttributes keeps only the id and the hint when the input has no error', () => {
        expect(fieldAttributes(errors, 'other')).toEqual({ id: 'other' });
        expect(fieldAttributes(errors, 'other', 'hint')).toEqual({ id: 'other', 'aria-describedby': 'hint' });
    });
});

describe('Form', () => {
    test('renders a form that disables its button while the request runs', () => {
        const html = String(Form({ method: 'post', action: '/x', class: 'stacked', children: 'Hi' }));
        expect(html).toBe('<form hx-disabled-elt="find button" method="post" action="/x" class="stacked">Hi</form>');
    });
});

test('an error message id cannot clash with the id of another input', () => {
    // Community "foo" and community "foo-error" are on the same page. "_" is not in a slug.
    const errors = [fieldError('rename-foo', 'Name', 'Bad.')];
    const messageId = fieldAttributes(errors, 'rename-foo')['aria-describedby'];
    expect(String(fieldErrorMessage(errors, 'rename-foo'))).toContain(`id="${messageId}"`);
    expect(messageId).not.toBe('rename-foo-error');
});

// Every .jsx file of the portal and its features, as text.
const SOURCES = import.meta.glob('/src/**/*.jsx', { query: '?raw', import: 'default', eager: true });

test('every form in the portal is a Form, so that its button is disabled while the request runs', () => {
    expect(Object.keys(SOURCES).length).toBeGreaterThan(5);
    for (const [path, source] of Object.entries(SOURCES)) {
        // layout.jsx has the one raw <form>, inside Form.
        const expected = path === '/src/portal/pages/layout.jsx' ? 1 : 0;
        expect(source.match(/<form\b/g)?.length ?? 0, path).toBe(expected);
    }
});

test('roleLabel shows the owner role as "System owner", and other roles with a capital letter', () => {
    expect(roleLabel('owner')).toBe('System owner');
    expect(roleLabel('admin')).toBe('Admin');
    expect(roleLabel('editor')).toBe('Editor');
});

describe('breadcrumbs', () => {
    const render = (items) => String(breadcrumbs(items));

    test('links every item that has an href, and the last item is the current page with no link', () => {
        const html = render([
            { text: 'Home', href: '/' },
            { text: 'Community <b>', href: '/c/main' },
            { text: 'Quotes', href: '/c/main/quotes' },
        ]);
        expect(html).toContain('aria-label="Breadcrumb"');
        expect(html).toContain('<a href="/">Home</a>');
        expect(html).toContain('<a href="/c/main">Community &lt;b&gt;</a>');
        expect(html).toContain('<li aria-current="page">Quotes</li>');
        expect(html).not.toContain('/c/main/quotes');
    });

    test('does not put a separator in the text', () => {
        expect(render([{ text: 'A', href: '/a' }, { text: 'B' }])).not.toContain('\u203A');
    });

    test('shows an item without an href as plain text', () => {
        const html = render([{ text: 'Plain' }, { text: 'Last' }]);
        expect(html).toContain('<li>Plain</li>');
    });
});

test('every page has a flash region that is empty when there is no message, and that holds the message when there is one', async () => {
    const env = makePortalEnv();
    const { cookie } = await signIn(env, {});
    const empty = await get(env, '/account', { cookie });
    expect(empty.body).toContain('<div id="flash-region" aria-live="polite"></div>');
    const flash = `__Host-flash=${encodeURIComponent(JSON.stringify({ type: 'success', text: 'Saved.' }))}`;
    const { body } = await get(env, '/account', { cookie: `${cookie}; ${flash}` });
    expect(body).toContain(`<div id="flash-region" aria-live="polite">${flashHtml('success', 'Saved.')}</div>`);
    expect(body.match(/id="flash-region"/g)).toHaveLength(1);
    // The region is in <main>, before the page content.
    expect(body.indexOf('<main>')).toBeLessThan(body.indexOf('id="flash-region"'));
});

test('a signed-out page has a flash region too', async () => {
    const env = makePortalEnv();
    expect((await get(env, '/')).body).toContain('id="flash-region"');
});

describe('flashOutOfBand()', () => {
    test('wraps the message for the flash region in a template', () => {
        expect(String(flashOutOfBand('error', 'Bad.'))).toBe(
            `<template><div hx-swap-oob="innerHTML:#flash-region">${flashHtml('error', 'Bad.')}</div></template>`,
        );
    });

    test('throws for an unknown type or empty text', () => {
        expect(() => flashOutOfBand('info', 'Hello.')).toThrow();
        expect(() => flashOutOfBand('success', '')).toThrow();
    });

    test('cuts a long text, like setFlash()', () => {
        expect(String(flashOutOfBand('success', 'a'.repeat(500)))).toContain(`>${'a'.repeat(200)}<`);
    });
});

// Adds communities c<from> up to c<to - 1>, each with a connected clip account.
async function connectClipAccounts(env, from, to) {
    for (let index = from; index < to; index++) {
        await createCommunity(env.DB, `c${index}`);
        await saveClipAccount(env, `c${index}`, {
            twitchUserId: String(index),
            displayName: `Name${index}`,
            accessToken: 'a',
            refreshToken: 'r',
            expiresAt: Date.now() + 3600_000,
        });
    }
}

// Adds communities t<from> up to t<to - 1>, each with a Twitch channel. Uses batches, because there can be over a hundred.
async function addChannelCommunities(env, from, to) {
    const statements = [];
    for (let index = from; index < to; index++) {
        statements.push(
            env.DB
                .prepare('INSERT INTO communities (id, name, secret_hash, twitch_channel_id, twitch_channel_name) VALUES (?, ?, ?, ?, ?)')
                .bind(`t${index}`, `Name t${index}`, `hash-${index}`, String(1000 + index), `Chan${index}`)
        );
    }
    await env.DB.batch(statements);
}

describe.each([
    {
        name: 'the clip accounts banner',
        text: (count, ending) => `${count} communities have a Twitch account connected for clips. Each hourly check covers up to 22 accounts. ${ending} Twitch requires each token to be checked every hour.`,
        near: 'Once more than 22 communities connect an account, the check will skip some tokens.',
        reached: 'The check skips some tokens.',
        warningAt: CLIP_ACCOUNTS_WARNING_AT,
        limit: CLIP_ACCOUNTS_PER_RUN,
        add: connectClipAccounts,
        community: 'c0',
    },
    {
        name: 'the Twitch channels banner',
        text: (count, ending) => `${count} communities have a Twitch channel. Each hourly name refresh checks up to 100 channels. ${ending}`,
        near: 'Once more than 100 communities set a channel, the refresh will skip some channel names.',
        reached: 'The refresh skips some channel names.',
        warningAt: CHANNELS_WARNING_AT,
        limit: MAX_CHANNELS_PER_RUN,
        add: addChannelCommunities,
        community: 't0',
    },
])('$name', ({ text, near, reached, warningAt, limit, add, community }) => {
    const banner = (count, ending) => `<p class="banner">${text(count, ending)}</p>`;
    const anyBanner = text(0, '').slice(1, 40);

    test('owners see the near text on every page at the threshold, and nothing below it', async () => {
        const env = makePortalEnv();
        const owner = await signIn(env, { owner: true });
        await add(env, 0, warningAt - 1);
        expect((await get(env, '/', { cookie: owner.cookie })).body).not.toContain(anyBanner);

        await add(env, warningAt - 1, warningAt);
        for (const path of ['/', '/account', '/communities', '/nowhere']) {
            expect((await get(env, path, { cookie: owner.cookie })).body, path).toContain(banner(warningAt, near));
        }
    });

    test('exactly at the limit, the near text shows because nothing is left out yet', async () => {
        const env = makePortalEnv();
        const owner = await signIn(env, { owner: true });
        await add(env, 0, limit);
        const body = (await get(env, '/', { cookie: owner.cookie })).body;
        expect(body).toContain(banner(limit, near));
        expect(body).not.toContain(banner(limit, reached));
    });

    test('above the limit, the reached text shows', async () => {
        const env = makePortalEnv();
        const owner = await signIn(env, { owner: true });
        await add(env, 0, limit + 1);
        const body = (await get(env, '/', { cookie: owner.cookie })).body;
        expect(body).toContain(banner(limit + 1, reached));
        expect(body).not.toContain(banner(limit + 1, near));
    });

    test('people who are not owners, and signed-out visitors, never see it', async () => {
        const env = makePortalEnv();
        await add(env, 0, warningAt);
        const admin = await signIn(env, { roles: { [community]: 'admin' } });
        expect((await get(env, `/c/${community}`, { cookie: admin.cookie })).body).not.toContain(anyBanner);
        expect((await get(env, '/')).body).not.toContain(anyBanner);
    });
});

test('the literal limits in the banner tests match the constants', () => {
    expect(CLIP_ACCOUNTS_PER_RUN).toBe(22);
    expect(MAX_CHANNELS_PER_RUN).toBe(100);
});

test('a failed capacity count hides the banners, still renders the page, and logs the failure', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const env = makePortalEnv();
    const owner = await signIn(env, { owner: true });
    await env.DB.prepare('DROP TABLE clip_settings').run();
    const { response, body } = await get(env, '/', { cookie: owner.cookie });
    expect(response.status).toBe(200);
    expect(body).not.toContain('communities have a Twitch');
    expect(errors.mock.calls.some(([message]) => message === 'Capacity count failed')).toBe(true);
    vi.restoreAllMocks();
});
