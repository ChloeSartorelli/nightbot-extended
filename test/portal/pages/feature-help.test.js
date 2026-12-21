import { expect, test } from 'vitest';
import { get, makePortalEnv, post, signIn } from '../../helpers/portal.js';
import { featureHelpLinks, featureSetupUrl, featureUsageUrl } from '../../../src/portal/pages/feature-help.jsx';
import { createCommunity, enableFeature } from '../../helpers/communities.js';

const run = async () => 'ok';

// The usage page's sentence about wrong input, as the page escapes it.
const WRONG_INPUT_TEXT = 'If a command needs input and the input is missing or badly formed, the bot replies with the command&#39;s usage line.';

// A feature with one command for everyone, one for moderators, and one with no query.
// The text has HTML characters, to check escaping.
const demo = {
    id: 'demo',
    label: 'Demo <b>',
    commands: {
        hello: {
            modOnly: false,
            run,
            query: 'name=$(querystring)',
            usage: '!hello [name]',
            description: 'Says <i>hello</i>.',
            examples: [{ input: '!hello Aroha', reply: 'Hello <Aroha>!' }],
        },
        wipe: {
            modOnly: true,
            run,
            usage: '!wipe',
            description: 'Wipes everything.',
            examples: [],
        },
    },
};
const empty = { id: 'empty', label: 'Empty', commands: {} };
// A feature whose commands take no input.
const quiet = {
    id: 'quiet',
    label: 'Quiet',
    commands: { ping: { modOnly: false, run, usage: '!ping', description: 'Replies.', examples: [] } },
};
// A feature with portal pages, so that it has a main page when it is on.
const withPortal = { id: 'withportal', label: 'With portal', commands: {}, portal: () => {} };
const features = { demo, empty, quiet, withportal: withPortal };

async function setUp(roles = { main: 'editor' }) {
    const env = makePortalEnv();
    await createCommunity(env.DB, 'main');
    await createCommunity(env.DB, 'other');
    const { cookie } = await signIn(env, { roles });
    return { env, cookie };
}

const setup = (env, cookie, path = '/c/main/features/demo/setup') => get(env, path, { cookie, features });

test('the setup page shows the dashboard values of each command', async () => {
    const { env, cookie } = await setUp();
    const { response, body } = await setup(env, cookie);
    expect(response.status).toBe(200);
    expect(body).toContain('https://nightbot.tv/commands/custom');
    expect(body).toContain('Add Command');
    for (const label of ['Command', 'Message', 'Userlevel', 'Alias']) {
        expect(body).toContain(`<th>${label}</th>`);
    }
    // Everyone command: base alias !botapi, and a message with the query.
    expect(body).toContain('<td><code>!hello</code></td>');
    expect(body).toContain('<td><code>action=hello&amp;name=$(querystring)</code></td>');
    expect(body).toContain('<code>everyone</code> (Normal User)');
    expect(body).toContain('<td><code>!botapi</code></td>');
    // Moderator command with no query: the message is only the action.
    expect(body).toContain('<td><code>action=wipe</code></td>');
    expect(body).toContain('<code>moderator</code> (Channel Moderator)');
    expect(body).toContain('<td><code>!botapi-mod</code></td>');
});

test('the setup page shows the chat line of each command with the right alias and userlevel', async () => {
    const { env, cookie } = await setUp();
    const { body } = await setup(env, cookie);
    expect(body).toContain('<code>!commands add !hello -a=!botapi action=hello&amp;name=$(querystring)</code>');
    expect(body).toContain('<code>!commands add !wipe -a=!botapi-mod -ul=moderator action=wipe</code>');
    expect(body).not.toContain('!hello -a=!botapi -ul');
});

test('the setup page says that the base commands must exist, and does not show a secret', async () => {
    const { env, cookie } = await setUp();
    const { body } = await setup(env, cookie);
    expect(body).toContain('<code>!botapi</code>');
    expect(body).toContain('<code>!botapi-mod</code>');
    expect(body).toContain('must already exist');
    expect(body).not.toContain('urlfetch');
});

test('the usage page shows the usage line, who can use it, the description, the examples, and the reply to wrong input', async () => {
    const { env, cookie } = await setUp();
    const { response, body } = await get(env, '/c/main/features/demo/usage', { cookie, features });
    expect(response.status).toBe(200);
    expect(body).toContain('<code>!hello [name]</code>');
    expect(body).toContain('Who can use it: everyone.');
    expect(body).toContain('<code>!wipe</code>');
    expect(body).toContain('Who can use it: moderators only.');
    expect(body).toContain('Wipes everything.');
    expect(body).toContain('<td><code>!hello Aroha</code></td>');
    expect(body).toContain('<td>Hello &lt;Aroha&gt;!</td>');
    expect(body).toContain(WRONG_INPUT_TEXT);
});

test('the usage page says where a command works only when it has platforms', async () => {
    const { env, cookie } = await setUp();
    const twitchOnly = { ...demo.commands.hello, platforms: ['twitch'] };
    const custom = { ...features, demo: { ...demo, commands: { hello: twitchOnly, wipe: demo.commands.wipe } } };
    const withPlatforms = await get(env, '/c/main/features/demo/usage', { cookie, features: custom });
    expect(withPlatforms.body.match(/Where it works/g)).toHaveLength(1);
    expect(withPlatforms.body).toContain('Where it works: Twitch chat only.');
    const without = await get(env, '/c/main/features/quiet/usage', { cookie, features });
    expect(without.body).not.toContain('Where it works');
});

test('the usage page lists several platforms with an Oxford comma', async () => {
    const { env, cookie } = await setUp();
    const cases = [
        [['twitch', 'discord'], 'Where it works: Twitch and Discord chat only.'],
        [['twitch', 'discord', 'youtube'], 'Where it works: Twitch, Discord, and YouTube chat only.'],
    ];
    for (const [platforms, line] of cases) {
        const custom = { demo: { ...demo, commands: { hello: { ...demo.commands.hello, platforms } } } };
        const { body } = await get(env, '/c/main/features/demo/usage', { cookie, features: custom });
        expect(body).toContain(line);
    }
});

test('the real quotes feature has setup and usage pages', async () => {
    const { env, cookie } = await setUp();
    const quotesSetup = await get(env, '/c/main/features/quotes/setup', { cookie });
    expect(quotesSetup.body).toContain('<code>!commands add !quote -a=!botapi action=quote&amp;id=$(querystring)</code>');
    expect(quotesSetup.body).toContain('<code>!commands add !addquote -a=!botapi-mod -ul=moderator action=addquote&amp;text=$(querystring)</code>');
    expect(quotesSetup.body).toContain('<code>!commands add !editquote -a=!botapi-mod -ul=moderator action=editquote&amp;text=$(querystring)</code>');
    expect(quotesSetup.body).toContain('<code>!commands add !delquote -a=!botapi-mod -ul=moderator action=delquote&amp;id=$(querystring)</code>');
    const quotesUsage = await get(env, '/c/main/features/quotes/usage', { cookie });
    expect(quotesUsage.body).toContain('<code>!quote [number or text]</code>');
    expect(quotesUsage.body).toContain('No matching quote found.');
});

test('feature and command text is escaped', async () => {
    const { env, cookie } = await setUp();
    for (const path of ['/c/main/features/demo/setup', '/c/main/features/demo/usage']) {
        const { body } = await setup(env, cookie, path);
        expect(body, path).toContain('Demo &lt;b&gt;');
        expect(body, path).not.toContain('Demo <b>');
    }
    const usage = await setup(env, cookie, '/c/main/features/demo/usage');
    expect(usage.body).toContain('Says &lt;i&gt;hello&lt;/i&gt;.');
    expect(usage.body).not.toContain('<i>hello</i>');
});

test('both pages open when the feature is off and when it is on', async () => {
    const { env, cookie } = await setUp();
    for (const path of ['/c/main/features/demo/setup', '/c/main/features/demo/usage']) {
        expect((await setup(env, cookie, path)).response.status, `${path} off`).toBe(200);
    }
    await enableFeature(env.DB, 'main', 'demo');
    for (const path of ['/c/main/features/demo/setup', '/c/main/features/demo/usage']) {
        expect((await setup(env, cookie, path)).response.status, `${path} on`).toBe(200);
    }
});

test('both pages need sign-in', async () => {
    const { env } = await setUp();
    for (const path of ['/c/main/features/demo/setup', '/c/main/features/demo/usage']) {
        const { response } = await get(env, path, { features });
        expect(response.status, path).toBe(303);
        expect(response.headers.get('Location')).toBe('/');
    }
});

test('both pages are a 404 for a user with no access to the community', async () => {
    const { env, cookie } = await setUp();
    for (const path of ['/c/other/features/demo/setup', '/c/other/features/demo/usage', '/c/nope/features/demo/setup']) {
        expect((await setup(env, cookie, path)).response.status, path).toBe(404);
    }
});

test('an unknown feature is a 404', async () => {
    const { env, cookie } = await setUp();
    for (const id of ['unknown', 'constructor', 'people']) {
        for (const page of ['setup', 'usage']) {
            const path = `/c/main/features/${id}/${page}`;
            expect((await setup(env, cookie, path)).response.status, path).toBe(404);
        }
    }
});

test('a feature with no commands says so on both pages', async () => {
    const { env, cookie } = await setUp();
    for (const page of ['setup', 'usage']) {
        const { response, body } = await setup(env, cookie, `/c/main/features/empty/${page}`);
        expect(response.status).toBe(200);
        expect(body).toContain('This feature has no chat commands.');
    }
});

test('the usage page leaves out the wrong-input sentence when no command takes input', async () => {
    const { env, cookie } = await setUp();
    for (const id of ['empty', 'quiet']) {
        const { body } = await setup(env, cookie, `/c/main/features/${id}/usage`);
        expect(body, id).not.toContain(WRONG_INPUT_TEXT);
    }
});

test('the pages only answer GET', async () => {
    const { env, cookie } = await setUp();
    const result = await post(env, '/c/main/features/demo/setup', { cookie, features });
    expect(result.response.status).toBe(405);
});

test('the setup page links to the Nightbot custom commands page', async () => {
    const { env, cookie } = await setUp();
    const { body } = await setup(env, cookie);
    expect(body).toMatch(/<a [^>]*href="https:\/\/nightbot\.tv\/commands\/custom"/);
});

test('both pages show a banner with a link to the community page when the feature is off', async () => {
    const { env, cookie } = await setUp();
    for (const path of ['/c/main/features/demo/setup', '/c/main/features/demo/usage', '/c/main/features/empty/setup', '/c/main/features/empty/usage']) {
        const { body } = await setup(env, cookie, path);
        expect(body, path).toMatch(/<p class="banner">[^]*is off for this community\. An admin or system owner can turn it on from the[^]*<a href="\/c\/main">community page<\/a>\./);
        // The banner comes directly after the heading.
        expect(body.indexOf('<p class="banner">'), path).toBeGreaterThan(body.indexOf('</h1>'));
        expect(body.slice(body.indexOf('</h1>'), body.indexOf('<p class="banner">')), path).toBe('</h1>');
    }
    const { body } = await setup(env, cookie);
    expect(body).toContain('Demo &lt;b&gt; is off for this community.');
});

test('both pages show no banner when the feature is on', async () => {
    const { env, cookie } = await setUp();
    await enableFeature(env.DB, 'main', 'demo');
    for (const path of ['/c/main/features/demo/setup', '/c/main/features/demo/usage']) {
        expect((await setup(env, cookie, path)).body, path).not.toContain('is off for this community');
    }
});

test('the banner depends on the feature setting of this community only', async () => {
    const { env, cookie } = await setUp({ main: 'editor', other: 'editor' });
    await enableFeature(env.DB, 'other', 'demo');
    expect((await setup(env, cookie)).body).toContain('is off for this community');
    expect((await setup(env, cookie, '/c/other/features/demo/setup')).body).not.toContain('is off for this community');
});

test('the chat name of a command is its name with a "!" in front', async () => {
    const { env, cookie } = await setUp();
    const setupBody = (await setup(env, cookie)).body;
    expect(setupBody).toContain('<td><code>!hello</code></td>');
    expect(setupBody).toContain('<code>!commands add !wipe ');
});

test('featureHelpLinks links to the Setup and Usage pages, with the escaped feature label as hidden context', async () => {
    const html = await featureHelpLinks('main', demo).toString();
    expect(html).toContain('<a href="/c/main/features/demo/setup">Set up in Nightbot<span class="visually-hidden"> Demo &lt;b&gt;</span></a>');
    expect(html).toContain('<a href="/c/main/features/demo/usage">Usage in chat<span class="visually-hidden"> Demo &lt;b&gt;</span></a>');
    expect(html).toContain('</a> · <a ');
});

test('the URL helpers give the Setup and Usage page URLs, and featureHelpLinks links to them', () => {
    expect(featureSetupUrl('main', 'demo')).toBe('/c/main/features/demo/setup');
    expect(featureUsageUrl('main', 'demo')).toBe('/c/main/features/demo/usage');
    const html = String(featureHelpLinks('main', demo));
    expect(html).toContain(`href="${featureSetupUrl('main', 'demo')}"`);
    expect(html).toContain(`href="${featureUsageUrl('main', 'demo')}"`);
});

test('the setup and usage pages have the new headings and titles', async () => {
    const { env, cookie } = await setUp();
    const setupPage = await setup(env, cookie, '/c/main/features/quiet/setup');
    expect(setupPage.body).toContain('<h1>Set up Quiet in Nightbot</h1>');
    expect(setupPage.body).toContain('<title>Set up Quiet in Nightbot - Nightbot Extended</title>');
    const usagePage = await setup(env, cookie, '/c/main/features/quiet/usage');
    expect(usagePage.body).toContain('<h1>Quiet usage in chat</h1>');
    expect(usagePage.body).toContain('<title>Quiet usage in chat - Nightbot Extended</title>');
    const noCommands = await setup(env, cookie, '/c/main/features/empty/setup');
    expect(noCommands.body).toContain('<h1>Set up Empty in Nightbot</h1>');
});

test('the setup and usage pages have a breadcrumb above the heading, and the feature links to its page when it has portal pages, on or off', async () => {
    const { env, cookie } = await setUp();
    const crumbs = (feature, current, featureCrumb) => (
        `<nav aria-label="Breadcrumb" class="breadcrumbs"><ol><li><a href="/c/main">Name of main</a></li><li>${featureCrumb}</li><li aria-current="page">${current}</li></ol></nav>`
    );
    const pages = [['setup', 'Set up in Nightbot'], ['usage', 'Usage in chat']];

    // Off, with portal pages.
    for (const [page, current] of pages) {
        const { body } = await setup(env, cookie, `/c/main/features/withportal/${page}`);
        expect(body, page).toContain(crumbs('withportal', current, '<a href="/c/main/withportal">With portal</a>'));
        expect(body.indexOf('class="breadcrumbs"')).toBeLessThan(body.indexOf('<h1>'));
    }
    // On, with portal pages.
    await enableFeature(env.DB, 'main', 'withportal');
    for (const [page, current] of pages) {
        const { body } = await setup(env, cookie, `/c/main/features/withportal/${page}`);
        expect(body, page).toContain(crumbs('withportal', current, '<a href="/c/main/withportal">With portal</a>'));
    }
    // On, without portal pages.
    await enableFeature(env.DB, 'main', 'demo');
    for (const [page, current] of pages) {
        const { body } = await setup(env, cookie, `/c/main/features/demo/${page}`);
        expect(body, page).toContain(crumbs('demo', current, 'Demo &lt;b&gt;'));
    }
});

test('the breadcrumb of the real quotes feature links to its list, even when quotes are off', async () => {
    const { env, cookie } = await setUp();
    const { body } = await get(env, '/c/main/features/quotes/setup', { cookie });
    expect(body).toContain('<li><a href="/c/main/quotes">Quotes</a></li><li aria-current="page">Set up in Nightbot</li>');
});
