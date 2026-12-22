import { beforeEach, describe, expect, test } from 'vitest';
import { env } from 'cloudflare:workers';
import { MAX_REPLY_LENGTH } from '../../../src/nightbot.js';
import { commands } from '../../../src/features/uwu/commands.js';
import { getUwuSettings, saveUwuSettings } from '../../../src/features/uwu/store.js';
import { createCommunity } from '../../helpers/communities.js';

const NO_TEXT_REPLY = "OwO why didn't u giv me sum text to uwuify??? (つ╥﹏╥)つ *bonks u*";
const TOO_LONG_REPLY = 'Ur message was too long! Twy a showt one, siwwy! (｡•̀ ⤙ •́ ｡ꐦ)';

const NO_EXTRAS = {
    faceChance: '0',
    actionChance: '0',
    uwuChance: '0',
    minPunctuation: '1',
    maxPunctuation: '1',
    faces: '',
    actions: '',
    replacements: 'hi=hai',
    keepWords: '',
};

let community;

beforeEach(async () => {
    community = await createCommunity(env.DB, 'main');
});

async function run(text) {
    const params = new URLSearchParams(text === undefined ? {} : { text });
    return commands.uwu.run({ db: env.DB, community, params, user: null });
}

test('anyone can use the command, and it shows the text argument', () => {
    expect(commands.uwu.modOnly).toBe(false);
    expect(commands.uwu.platforms).toBeUndefined();
    expect(commands.uwu.query).toBe('text=$(querystring)');
});

describe('run', () => {
    test.each([undefined, '', '   '])('no text (%j) gets the fixed reply', async (text) => {
        expect(await run(text)).toBe(NO_TEXT_REPLY);
    });

    test.each(['!!!', '/ . ~'])('text of only prefixes (%j) gets the no-text reply', async (text) => {
        expect(await run(text)).toBe(NO_TEXT_REPLY);
    });

    test('a reply does not start with a command prefix', async () => {
        await saveUwuSettings(env.DB, 'main', NO_EXTRAS);
        expect(await run('!quote 1')).toBe('quote 1');
        expect(await run('/ban x')).toBe('ban x');
    });

    test('the default keep words are not changed by the letter rules', async () => {
        await getUwuSettings(env.DB, 'main');
        await env.DB.prepare('UPDATE uwu_settings SET face_chance = 0, action_chance = 0, uwu_chance = 0').run();
        expect(await run('long log rank')).toBe('long log rank');
        expect(await run('longs logging lanky')).toBe('longs logging lanky');
    });

    test('text is uwuified with the community settings', async () => {
        await saveUwuSettings(env.DB, 'main', NO_EXTRAS);
        expect(await run('Hi, really')).toBe('hai, weawwy');
    });

    test('a reply that is too long is tried again with no extras', async () => {
        await saveUwuSettings(env.DB, 'main', {
            ...NO_EXTRAS,
            faceChance: '100',
            faces: 'F'.repeat(100),
            minPunctuation: '10',
            maxPunctuation: '10',
        });
        const text = `${'a '.repeat(170)}hi!`;
        const reply = await run(text);
        expect(reply).toBe(`${'a '.repeat(170)}hai!`);
        expect(Array.from(reply).length).toBeLessThanOrEqual(MAX_REPLY_LENGTH);
    });

    test.each([
        ['an action', { actionChance: '100', actions: 'A'.repeat(100) }],
        ['UwU or OwO', { uwuChance: '100' }],
    ])('the second try has no %s', async (_, overrides) => {
        await saveUwuSettings(env.DB, 'main', { ...NO_EXTRAS, ...overrides });
        const text = 'a'.repeat(MAX_REPLY_LENGTH);
        expect(await run(text)).toBe(text);
    });

    test('a reply that is still too long gets the fixed message', async () => {
        await saveUwuSettings(env.DB, 'main', NO_EXTRAS);
        expect(await run('a '.repeat(300))).toBe(TOO_LONG_REPLY);
    });

    test('length is counted in code points', async () => {
        await saveUwuSettings(env.DB, 'main', NO_EXTRAS);
        const text = '😀'.repeat(MAX_REPLY_LENGTH);
        expect(await run(text)).toBe(text);
        expect(await run(`${text}😀`)).toBe(TOO_LONG_REPLY);
    });
});
