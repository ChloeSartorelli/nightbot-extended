import { describe, expect, test } from 'vitest';
import { expectFieldError, flashHtml, followRedirect, get, inputTag, makePortalEnv, post, signIn } from '../../helpers/portal.js';
import { SECRET, createCommunity, enableFeature, secretFrom, secretHash } from '../../helpers/communities.js';
import { sha256Hex } from '../../../src/crypto.js';

test('members see the community name', async () => {
    const env = makePortalEnv();
    await env.DB.prepare("INSERT INTO communities (id, name, secret_hash) VALUES ('main', '<script>x</script>', 'h')").run();
    const { cookie } = await signIn(env, { roles: { main: 'editor' } });
    const { response, body } = await get(env, '/c/main', { cookie });
    expect(response.status).toBe(200);
    expect(body).toContain('<h1>&lt;script&gt;x&lt;/script&gt;</h1>');
});

const QUOTES_LINK = 'href="/c/main/quotes"';
const READ_ONLY_NOTE = 'Only admins and system owners can turn features on or off.';

// The one <input> tag of the quotes checkbox.
function quotesInput(body) {
    const tags = body.match(/<input\b[^>]*\bvalue="quotes"[^>]*>/g) ?? [];
    expect(tags.length).toBe(1);
    return tags[0];
}

// The <label> of the quotes checkbox.
function quotesLabel(body) {
    const id = /\bid="([^"]*)"[^>]*\bvalue="quotes"|\bvalue="quotes"[^>]*\bid="([^"]*)"/.exec(quotesInput(body));
    const inputId = id?.[1] ?? id?.[2];
    expect(inputId).toBeTruthy();
    const labels = (body.match(/<label\b[^>]*>[\s\S]*?<\/label>/g) ?? []).filter((label) => label.includes(`for="${inputId}"`));
    expect(labels.length).toBe(1);
    return labels[0];
}

// The text a screen reader gets for the link to the quotes pages.
function quotesLinkText(body) {
    const link = body.match(/<a\b[^>]*href="\/c\/main\/quotes"[^>]*>[\s\S]*?<\/a>/)?.[0] ?? '';
    return link.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
}

const hasFeaturesForm = (body) => /<form\b[^>]*action="[^"]*\/features"/.test(body);

test('an admin sees an unticked checkbox for a feature that is off, with its Manage link, and a Save button', async () => {
    const env = makePortalEnv();
    await createCommunity(env.DB, 'main');
    const { cookie } = await signIn(env, { roles: { main: 'admin' } });
    const { body } = await get(env, '/c/main', { cookie });
    expect(hasFeaturesForm(body)).toBe(true);
    const input = quotesInput(body);
    expect(input).toContain('type="checkbox"');
    expect(input).toContain('name="feature"');
    expect(input).not.toMatch(/\bchecked\b/);
    expect(input).not.toMatch(/\bdisabled\b/);
    expect(quotesLabel(body)).toContain('Quotes');
    expect(body).toContain(QUOTES_LINK);
    expect(body).toContain('>Save</button>');
    expect(body).not.toContain(READ_ONLY_NOTE);
});

test('an admin sees a ticked checkbox and a Manage link for a feature that is on', async () => {
    const env = makePortalEnv();
    await createCommunity(env.DB, 'main');
    await enableFeature(env.DB, 'main', 'quotes');
    const { cookie } = await signIn(env, { roles: { main: 'admin' } });
    const { body } = await get(env, '/c/main', { cookie });
    const input = quotesInput(body);
    expect(input).toMatch(/\bchecked\b/);
    expect(input).not.toMatch(/\bdisabled\b/);
    expect(body).toContain(QUOTES_LINK);
});

test('the Manage link has the feature label in its accessible text', async () => {
    const env = makePortalEnv();
    await createCommunity(env.DB, 'main');
    await enableFeature(env.DB, 'main', 'quotes');
    const { cookie } = await signIn(env, { roles: { main: 'admin' } });
    const { body } = await get(env, '/c/main', { cookie });
    const text = quotesLinkText(body);
    expect(text).toContain('Manage');
    expect(text).toContain('Quotes');
});

test('Setup and Usage links show whether the feature is on or off, and their accessible text includes the label', async () => {
    const env = makePortalEnv();
    await createCommunity(env.DB, 'main');
    const { cookie } = await signIn(env, { roles: { main: 'editor' } });
    const linkText = (body, href) => (
        (body.match(new RegExp(`<a\\b[^>]*href="${href}"[^>]*>[\\s\\S]*?</a>`))?.[0] ?? '')
            .replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim()
    );
    for (const enabled of [false, true]) {
        if (enabled) {
            await enableFeature(env.DB, 'main', 'quotes');
        }
        const { body } = await get(env, '/c/main', { cookie });
        expect(linkText(body, '/c/main/features/quotes/setup')).toBe('Setup Quotes');
        expect(linkText(body, '/c/main/features/quotes/usage')).toBe('Usage Quotes');
    }
});

test('an editor sees disabled checkboxes, a read-only note, and no Save button or form', async () => {
    const env = makePortalEnv();
    await createCommunity(env.DB, 'main');
    const { cookie } = await signIn(env, { roles: { main: 'editor' } });
    const { body } = await get(env, '/c/main', { cookie });
    const input = quotesInput(body);
    expect(input).toMatch(/\bdisabled\b/);
    expect(input).not.toMatch(/\bchecked\b/);
    expect(body).toContain(READ_ONLY_NOTE);
    expect(body).not.toContain('>Save</button>');
    expect(hasFeaturesForm(body)).toBe(false);
});

test('an editor still gets a Manage link for a feature that is on', async () => {
    const env = makePortalEnv();
    await createCommunity(env.DB, 'main');
    await enableFeature(env.DB, 'main', 'quotes');
    const { cookie } = await signIn(env, { roles: { main: 'editor' } });
    const { body } = await get(env, '/c/main', { cookie });
    const input = quotesInput(body);
    expect(input).toMatch(/\bchecked\b/);
    expect(input).toMatch(/\bdisabled\b/);
    expect(body).toContain(QUOTES_LINK);
});

test('a feature that is on in another community is off here', async () => {
    const env = makePortalEnv();
    await createCommunity(env.DB, 'main');
    await createCommunity(env.DB, 'other');
    await enableFeature(env.DB, 'other', 'quotes');
    const { cookie } = await signIn(env, { owner: true });
    const { body } = await get(env, '/c/main', { cookie });
    expect(quotesInput(body)).not.toMatch(/\bchecked\b/);
    expect(body).toContain(QUOTES_LINK);
});

test('quotes are kept when the feature is turned off and are back when it is turned on again', async () => {
    const env = makePortalEnv();
    await createCommunity(env.DB, 'main');
    const { cookie } = await signIn(env, { roles: { main: 'admin' } });
    await env.DB.prepare("INSERT INTO quotes (community_id, num, text) VALUES ('main', 1, 'keep me')").run();
    const save = (form) => post(env, '/c/main/features', { cookie, form });

    await save(new URLSearchParams([['feature', 'quotes']]));
    expect((await get(env, '/c/main/quotes', { cookie })).body).toContain('keep me');

    await save(new URLSearchParams());
    // The page still opens, as a list with no forms or buttons.
    const whileOff = await get(env, '/c/main/quotes', { cookie });
    expect(whileOff.response.status).toBe(200);
    expect(whileOff.body).toContain('keep me');
    expect((await env.DB.prepare('SELECT COUNT(*) AS total FROM quotes').first()).total).toBe(1);

    await save(new URLSearchParams([['feature', 'quotes']]));
    expect((await get(env, '/c/main/quotes', { cookie })).body).toContain('keep me');
});

// The links of the tab bar, as [text, href, isCurrent]. Empty when there is no tab bar.
function tabLinks(body) {
    const nav = /<nav\b[^>]*aria-label="Community sections"[^>]*>([\s\S]*?)<\/nav>/.exec(body)?.[1] ?? '';
    return [...nav.matchAll(/<a\b([^>]*)>([^<]*)<\/a>/g)].map((match) => [
        match[2],
        /\bhref="([^"]*)"/.exec(match[1])?.[1],
        match[1].includes('aria-current="page"'),
    ]);
}

describe('the tab bar', () => {
    test.each([
        ['an owner', { owner: true }, [
            ['Features', '/c/main', true],
            ['People', '/c/main/people', false],
            ['Secret', '/c/main/secret', false],
            ['Twitch channel', '/c/main/channel', false],
        ]],
        ['an admin', { roles: { main: 'admin' } }, [
            ['Features', '/c/main', true],
            ['People', '/c/main/people', false],
            ['Secret', '/c/main/secret', false],
        ]],
    ])('%s sees the right tabs', async (label, options, expected) => {
        const env = makePortalEnv();
        await createCommunity(env.DB, 'main');
        const { cookie } = await signIn(env, options);
        const { body } = await get(env, '/c/main', { cookie });
        expect(tabLinks(body)).toEqual(expected);
    });

    test('an editor sees no tab bar, and a visible Features heading', async () => {
        const env = makePortalEnv();
        await createCommunity(env.DB, 'main');
        const { cookie } = await signIn(env, { roles: { main: 'editor' } });
        const { body } = await get(env, '/c/main', { cookie });
        expect(body).not.toContain('Community sections');
        expect(body).toContain('<h2>Features</h2>');
        expect(body).not.toContain('href="/c/main/people"');
        expect(body).not.toContain('href="/c/main/secret"');
    });

    test('the current tab is marked on each page, and the tab heading is hidden', async () => {
        const env = makePortalEnv();
        await createCommunity(env.DB, 'main');
        const { cookie } = await signIn(env, { owner: true });
        for (const [path, current] of [
            ['/c/main', 'Features'],
            ['/c/main/people', 'People'],
            ['/c/main/secret', 'Secret'],
            ['/c/main/channel', 'Twitch channel'],
        ]) {
            const { body } = await get(env, path, { cookie });
            expect(tabLinks(body).filter(([, , isCurrent]) => isCurrent).map(([name]) => name), path).toEqual([current]);
            expect(body, path).toContain(`<h2 class="visually-hidden">${current}</h2>`);
            expect(body, path).toContain('<h1>Name of main</h1>');
        }
    });

    test('the page titles name the tab', async () => {
        const env = makePortalEnv();
        await createCommunity(env.DB, 'main');
        const { cookie } = await signIn(env, { roles: { main: 'admin' } });
        const title = async (path) => (await get(env, path, { cookie })).body.match(/<title>([^<]*)<\/title>/)?.[1];
        expect(await title('/c/main')).toBe('Name of main - Nightbot Extended');
        expect(await title('/c/main/people')).toBe('People - Name of main - Nightbot Extended');
        expect(await title('/c/main/secret')).toBe('Secret - Name of main - Nightbot Extended');
    });

    test('the tab links swap only the region of the page', async () => {
        const env = makePortalEnv();
        await createCommunity(env.DB, 'main');
        const { cookie } = await signIn(env, { roles: { main: 'admin' } });
        const { body } = await get(env, '/c/main', { cookie });
        expect(body).toContain('id="community-region"');
        const link = /<a\b[^>]*href="\/c\/main\/people"[^>]*>/.exec(body)?.[0] ?? '';
        expect(link).toContain('hx-target="#community-region"');
        expect(link).toContain('hx-select="#community-region"');
        expect(link).toContain('hx-swap="outerHTML"');
        expect(link).toContain('hx-push-url="true"');
        // The flash region is swapped with the tab, so an old message does not stay.
        expect(link).toContain('hx-select-oob="#flash-region:innerHTML"');
        // The tab bar is inside the region, so that the current tab updates.
        expect(body.indexOf('id="community-region"')).toBeLessThan(body.indexOf('Community sections'));
    });
});

describe('the features table', () => {
    const rowOf = (body, id) => new RegExp(`<tr>(?:(?!</tr>)[\\s\\S])*value="${id}"[\\s\\S]*?</tr>`).exec(body)?.[0] ?? '';

    test('has Feature, On, and Pages columns', async () => {
        const env = makePortalEnv();
        await createCommunity(env.DB, 'main');
        const { cookie } = await signIn(env, { roles: { main: 'admin' } });
        const { body } = await get(env, '/c/main', { cookie });
        expect([...body.matchAll(/<th>([^<]*)<\/th>/g)].map((match) => match[1])).toEqual(['Feature', 'On', 'Pages']);
    });

    test.each([false, true])('always shows Manage, Setup, and Usage (on: %s)', async (enabled) => {
        const env = makePortalEnv();
        await createCommunity(env.DB, 'main');
        if (enabled) {
            await enableFeature(env.DB, 'main', 'quotes');
        }
        const { cookie } = await signIn(env, { roles: { main: 'admin' } });
        const row = rowOf((await get(env, '/c/main', { cookie })).body, 'quotes');
        expect(row).toContain('href="/c/main/features/quotes/setup"');
        expect(row).toContain('href="/c/main/features/quotes/usage"');
        expect(row).toContain('href="/c/main/quotes"');
    });

    test('shows no Manage link for an enabled feature without portal pages', async () => {
        const env = makePortalEnv();
        await createCommunity(env.DB, 'main');
        await enableFeature(env.DB, 'main', 'plain');
        const { cookie } = await signIn(env, { roles: { main: 'admin' } });
        const features = {
            plain: { id: 'plain', label: 'Plain', commands: {} },
        };
        const { body } = await get(env, '/c/main', { cookie, features });
        const row = rowOf(body, 'plain');
        expect(row).toMatch(/\bchecked\b/);
        expect(row).not.toContain('Manage');
        expect(row).toContain('href="/c/main/features/plain/setup"');
    });

    test('shows the empty text when there are no features', async () => {
        const env = makePortalEnv();
        await createCommunity(env.DB, 'main');
        const { cookie } = await signIn(env, { roles: { main: 'admin' } });
        const { body } = await get(env, '/c/main', { cookie, features: {} });
        expect(body).toContain('No features yet.');
        expect(body).not.toContain('<table');
    });
});

describe('the secret page', () => {
    test.each([
        ['an owner', { owner: true }, 200],
        ['an admin', { roles: { main: 'admin' } }, 200],
        ['an editor', { roles: { main: 'editor' } }, 403],
        ['a user with a role in another community only', { roles: { other: 'admin' } }, 404],
    ])('%s opening it gets %i', async (label, options, status) => {
        const env = makePortalEnv();
        await createCommunity(env.DB, 'main');
        await createCommunity(env.DB, 'other');
        const { cookie } = await signIn(env, options);
        expect((await get(env, '/c/main/secret', { cookie })).response.status).toBe(status);
    });

    test('the Features page does not show the secret section', async () => {
        const env = makePortalEnv();
        await createCommunity(env.DB, 'main');
        const { cookie } = await signIn(env, { roles: { main: 'admin' } });
        const { body } = await get(env, '/c/main', { cookie });
        expect(body).not.toContain('Rotate secret');
        expect(body).not.toContain('rotate-dialog');
    });
});

test('a community the user has no role in looks the same as one that does not exist', async () => {
    const env = makePortalEnv();
    await createCommunity(env.DB, 'main');
    await createCommunity(env.DB, 'other');
    const { cookie } = await signIn(env, { roles: { main: 'editor' } });
    const hidden = await get(env, '/c/other', { cookie });
    const missing = await get(env, '/c/nope', { cookie });
    expect(hidden.response.status).toBe(404);
    expect(missing.response.status).toBe(404);
    // The IDs of the name tooltips in the header differ between renders.
    const normalise = (body) => body.replace(/chip-tip-[0-9a-f]+/g, 'chip-tip');
    expect(normalise(hidden.body)).toBe(normalise(missing.body));
});

test('owners can open any community', async () => {
    const env = makePortalEnv();
    await createCommunity(env.DB, 'main');
    const { cookie } = await signIn(env, { owner: true });
    expect((await get(env, '/c/main', { cookie })).response.status).toBe(200);
});

test('saving features shows a message on the community page, once', async () => {
    const env = makePortalEnv();
    await createCommunity(env.DB, 'main');
    const { cookie } = await signIn(env, { roles: { main: 'admin' } });
    const saved = await followRedirect(env, cookie, await post(env, '/c/main/features', { cookie, form: { feature: 'quotes' } }));
    expect(saved.location).toBe('/c/main');
    expect(saved.body).toContain(flashHtml('success', 'Features saved.'));
    expect((await get(env, '/c/main', { cookie })).body).not.toContain('class="flash');
});

describe('rotating the secret', () => {
    const rotate = (env, cookie, form = { confirm: 'Name of main' }) => post(env, '/c/main/secret/rotate', { cookie, form });
    const storedHash = (env) => secretHash(env.DB, 'main');
    const hasRotateButton = (body) => body.includes('Rotate secret</button>');

    test.each([
        ['an owner', { owner: true }],
        ['an admin', { roles: { main: 'admin' } }],
    ])('%s sees the button, can rotate, and sees the new secret once', async (label, options) => {
        const env = makePortalEnv();
        await createCommunity(env.DB, 'main', SECRET);
        const { cookie } = await signIn(env, options);
        const page = await get(env, '/c/main/secret', { cookie });
        expect(hasRotateButton(page.body)).toBe(true);
        expect(page.body).toContain('action="/c/main/secret/rotate"');
        expect(page.body).toMatch(/<button [^>]*commandfor="rotate-dialog"[^>]*command="show-modal"/);
        const dialog = /<dialog id="rotate-dialog"[^>]*>/.exec(page.body)?.[0] ?? '';
        expect(dialog).toContain('data-confirm-name="Name of main"');
        expect(dialog).not.toContain('data-open');
        expect(page.body).toContain('<h2 id="rotate-dialog_title">Rotate the secret of Name of main</h2>');
        expect(page.body).toContain('The old secret stops working straight away.');
        expect(page.body).toContain('Type <code>Name of main</code> to confirm');
        const input = inputTag(page.body, 'confirm-rotate');
        expect(input).toContain('name="confirm"');
        expect(input).toContain('required');
        expect(page.body).not.toContain('type="checkbox" name="confirm"');

        const { response, body } = await rotate(env, cookie);
        expect(response.status).toBe(200);
        expect(body).toContain(flashHtml('success', 'Secret for &quot;main&quot; rotated.'));
        const secret = secretFrom(body);
        expect(secret).not.toBe(null);
        expect(body).toContain(`$(urlfetch https://${env.BOT_HOST}/${secret}/run?$(query))`);
        expect(await storedHash(env)).toBe(await sha256Hex(secret));
        expect(secret).not.toBe(SECRET);
        expect(secretFrom((await get(env, '/c/main/secret', { cookie })).body)).toBe(null);
        expect(body).toContain('<h2 class="visually-hidden">Secret</h2>');
    });

    test.each([
        ['an owner, with no confirm', { owner: true }, {}, ''],
        ['an admin, with no confirm', { roles: { main: 'admin' } }, {}, ''],
        ['an admin, with the old checkbox value', { roles: { main: 'admin' } }, { confirm: 'yes' }, 'yes'],
        ['an admin, with a wrong name', { roles: { main: 'admin' } }, { confirm: 'name of main' }, 'name of main'],
    ])('%s, cannot rotate', async (label, options, form, typed) => {
        const env = makePortalEnv();
        await createCommunity(env.DB, 'main', SECRET);
        const { cookie } = await signIn(env, options);
        const before = await storedHash(env);
        const { response, body } = await rotate(env, cookie, form);
        expect(response.status).toBe(400);
        expectFieldError(body, {
            inputId: 'confirm-rotate',
            label: 'Type Name of main to confirm',
            message: 'To rotate the secret, type the community name exactly: Name of main',
        });
        expect(body).toMatch(/<dialog id="rotate-dialog"[^>]*data-open="true"/);
        expect(inputTag(body, 'confirm-rotate')).toContain(`value="${typed}"`);
        expect(secretFrom(body)).toBe(null);
        expect(await storedHash(env)).toBe(before);
    });

    test('an admin can rotate with extra spaces in the typed name', async () => {
        const env = makePortalEnv();
        await createCommunity(env.DB, 'main', SECRET);
        const { cookie } = await signIn(env, { roles: { main: 'admin' } });
        const { response, body } = await rotate(env, cookie, { confirm: '  Name   of main ' });
        expect(response.status).toBe(200);
        expect(secretFrom(body)).not.toBe(null);
        expect(await storedHash(env)).not.toBe(await sha256Hex(SECRET));
    });

    test('an editor sees no Secret section, and cannot rotate', async () => {
        const env = makePortalEnv();
        await createCommunity(env.DB, 'main');
        const { cookie } = await signIn(env, { roles: { main: 'editor' } });
        const before = await storedHash(env);
        const { body } = await get(env, '/c/main', { cookie });
        expect(hasRotateButton(body)).toBe(false);
        expect(body).not.toContain('Secret</h2>');
        expect(body).not.toContain('rotate-dialog');
        expect((await rotate(env, cookie)).response.status).toBe(403);
        expect(await storedHash(env)).toBe(before);
    });

    test('a user with no role gets a 404', async () => {
        const env = makePortalEnv();
        await createCommunity(env.DB, 'main');
        await createCommunity(env.DB, 'other');
        const { cookie } = await signIn(env, { roles: { other: 'admin' } });
        const before = await storedHash(env);
        expect((await rotate(env, cookie)).response.status).toBe(404);
        expect(await storedHash(env)).toBe(before);
    });

    test('an unknown community is a 404', async () => {
        const env = makePortalEnv();
        const { cookie } = await signIn(env, { owner: true });
        expect((await post(env, '/c/nope/secret/rotate', { cookie, form: { confirm: 'nope' } })).response.status).toBe(404);
    });
});
