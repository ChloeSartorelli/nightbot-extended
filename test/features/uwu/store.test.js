import { describe, expect, test } from 'vitest';
import { env } from 'cloudflare:workers';
import { createCommunity } from '../../helpers/communities.js';
import { validUwuForm as valid } from '../../helpers/uwu.js';
import { getUwuSettings, resetUwuSettings, saveUwuSettings } from '../../../src/features/uwu/store.js';

const rowCount = async (communityId = 'main') => (
    (await env.DB.prepare('SELECT COUNT(*) AS total FROM uwu_settings WHERE community_id = ?').bind(communityId).first()).total
);

describe('getUwuSettings', () => {
    test('the first read adds the row with the defaults from the database', async () => {
        await createCommunity(env.DB, 'main');
        expect(await rowCount()).toBe(0);
        const settings = await getUwuSettings(env.DB, 'main');
        expect(await rowCount()).toBe(1);
        expect(settings).toMatchObject({
            faceChance: 25,
            actionChance: 25,
            uwuChance: 30,
            minPunctuation: 1,
            maxPunctuation: 5,
        });
        expect(settings.faces).toHaveLength(28);
        expect(settings.faces[0]).toBe('XD');
        expect(settings.faces).toContain('꧁⎝ 𓆩༺✧༻𓆪 ⎠꧂');
        expect(settings.faces).toContain('(👍🏻ᴗ _ᴗ)👍🏻');
        expect(settings.actions).toHaveLength(19);
        expect(settings.actions[0]).toBe('huggles');
        expect(settings.replacements.size).toBe(27);
        expect(settings.replacements.get('you')).toBe('u');
        expect(settings.replacements.get('your')).toBe('ur');
        expect(settings.replacements.get('uwu')).toBe('UwU');
        expect(settings.text.keepWords.split('\n')).toEqual([
            'long', 'longs', 'log', 'logs', 'logged', 'logging', 'lop', 'lops', 'patty', 'patties',
            'rank', 'ranks', 'ranked', 'ranking', 'ranker', 'lank', 'lanky',
        ]);
        expect(settings.text.faces.split('\n')).toHaveLength(28);
    });

    test('reading twice does not add a second row or change the settings', async () => {
        await createCommunity(env.DB, 'main');
        const first = await getUwuSettings(env.DB, 'main');
        const second = await getUwuSettings(env.DB, 'main');
        expect(await rowCount()).toBe(1);
        expect(second).toEqual(first);
    });

    test('a read does not touch another community', async () => {
        await createCommunity(env.DB, 'main');
        await createCommunity(env.DB, 'other');
        await getUwuSettings(env.DB, 'main');
        expect(await rowCount('other')).toBe(0);
    });

    test('lists are parsed: blank lines dropped, keep words lowercased, replacements split at the first =', async () => {
        await createCommunity(env.DB, 'main');
        await getUwuSettings(env.DB, 'main');
        await env.DB
            .prepare('UPDATE uwu_settings SET faces = ?, keep_words = ?, replacements = ?')
            .bind(' a \n\n b ', 'LOL\n\nRofl', 'Foo = bar=baz\nnoequals\n=x\ny=\n')
            .run();
        const settings = await getUwuSettings(env.DB, 'main');
        expect(settings.faces).toEqual(['a', 'b']);
        expect(settings.keepWords).toEqual(['lol', 'rofl']);
        expect([...settings.replacements]).toEqual([['foo', 'bar=baz']]);
    });
});

describe('saveUwuSettings', () => {
    test('saves everything and reads it back', async () => {
        await createCommunity(env.DB, 'main');
        expect(await saveUwuSettings(env.DB, 'main', valid())).toEqual({ ok: true });
        const settings = await getUwuSettings(env.DB, 'main');
        expect(settings).toMatchObject({ faceChance: 10, actionChance: 20, uwuChance: 30, minPunctuation: 2, maxPunctuation: 3 });
        expect(settings.faces).toEqual([':3', '>:3']);
        expect(settings.actions).toEqual(['waves']);
        expect([...settings.replacements]).toEqual([['hello', 'hewwo'], ['bye', 'bai']]);
        expect(settings.keepWords).toEqual(['lol', 'rofl']);
        expect(await rowCount()).toBe(1);
    });

    test('saving over the default row changes all nine fields', async () => {
        await createCommunity(env.DB, 'main');
        await getUwuSettings(env.DB, 'main');
        const form = valid({
            faceChance: '1', actionChance: '2', uwuChance: '3', minPunctuation: '4', maxPunctuation: '6',
            faces: 'f', actions: 'a', replacements: 'r=s', keepWords: 'k',
        });
        expect(await saveUwuSettings(env.DB, 'main', form)).toEqual({ ok: true });
        const settings = await getUwuSettings(env.DB, 'main');
        expect(settings).toMatchObject({
            faceChance: 1, actionChance: 2, uwuChance: 3, minPunctuation: 4, maxPunctuation: 6,
            faces: ['f'], actions: ['a'], keepWords: ['k'],
        });
        expect([...settings.replacements]).toEqual([['r', 's']]);
        expect(await rowCount()).toBe(1);
    });

    test('list lines are cleaned before they are saved', async () => {
        await createCommunity(env.DB, 'main');
        await saveUwuSettings(env.DB, 'main', valid({ faces: '  a    b  \r\n\r\nc\r\n', keepWords: 'lol \r\n' }));
        const { text } = await getUwuSettings(env.DB, 'main');
        expect(text.faces).toBe('a b\nc');
        expect(text.keepWords).toBe('lol');
    });

    test('empty lists are allowed', async () => {
        await createCommunity(env.DB, 'main');
        expect(await saveUwuSettings(env.DB, 'main', valid({ faces: '', actions: ' \n ', replacements: '', keepWords: '' }))).toEqual({ ok: true });
        const settings = await getUwuSettings(env.DB, 'main');
        expect(settings.faces).toEqual([]);
        expect(settings.actions).toEqual([]);
        expect(settings.replacements.size).toBe(0);
    });

    test.each([
        ['faceChance', '101'],
        ['faceChance', '-1'],
        ['faceChance', '1.5'],
        ['faceChance', ''],
        ['actionChance', 'abc'],
        ['uwuChance', '1e1'],
        ['minPunctuation', '0'],
        ['minPunctuation', '11'],
        ['maxPunctuation', '0'],
        ['maxPunctuation', '11'],
    ])('%s of "%s" is refused, and nothing is written', async (field, value) => {
        await createCommunity(env.DB, 'main');
        const result = await saveUwuSettings(env.DB, 'main', valid({ [field]: value }));
        expect(Object.keys(result.errors)).toEqual([field]);
        expect(await rowCount()).toBe(0);
    });

    test('the most marks must not be fewer than the fewest', async () => {
        await createCommunity(env.DB, 'main');
        const result = await saveUwuSettings(env.DB, 'main', valid({ minPunctuation: '4', maxPunctuation: '3' }));
        expect(Object.keys(result.errors)).toEqual(['maxPunctuation']);
        expect(result.errors.maxPunctuation).toBe('Use a number that is at least the fewest repeated punctuation marks.');
        expect(await saveUwuSettings(env.DB, 'main', valid({ minPunctuation: '3', maxPunctuation: '3' }))).toEqual({ ok: true });
    });

    test.each([
        ['replacements', 'noequals'],
        ['replacements', 'two words=x'],
        ['replacements', '=x'],
        ['replacements', 'x='],
        ['keepWords', 'two words'],
        ['faces', 'x'.repeat(101)],
        ['faces', Array.from({ length: 101 }, (_, i) => `f${i}`).join('\n')],
    ])('%s with a bad value is refused, and nothing is written', async (field, value) => {
        await createCommunity(env.DB, 'main');
        await getUwuSettings(env.DB, 'main');
        const before = await getUwuSettings(env.DB, 'main');
        const result = await saveUwuSettings(env.DB, 'main', valid({ [field]: value }));
        expect(Object.keys(result.errors)).toEqual([field]);
        expect(await getUwuSettings(env.DB, 'main')).toEqual(before);
    });

    test('100 lines and 100 characters are allowed, counting code points', async () => {
        await createCommunity(env.DB, 'main');
        const lines = Array.from({ length: 100 }, () => '👍'.repeat(100)).join('\n');
        expect(await saveUwuSettings(env.DB, 'main', valid({ faces: lines }))).toEqual({ ok: true });
    });

    test('several errors are all returned', async () => {
        await createCommunity(env.DB, 'main');
        const result = await saveUwuSettings(env.DB, 'main', valid({ faceChance: 'x', keepWords: 'a b' }));
        expect(Object.keys(result.errors).sort()).toEqual(['faceChance', 'keepWords']);
    });

    test('settings are kept per community', async () => {
        await createCommunity(env.DB, 'main');
        await createCommunity(env.DB, 'other');
        await saveUwuSettings(env.DB, 'main', valid({ faceChance: '77' }));
        expect((await getUwuSettings(env.DB, 'other')).faceChance).toBe(25);
    });
});

describe('resetUwuSettings', () => {
    test('deletes the row, so the next read has the defaults', async () => {
        await createCommunity(env.DB, 'main');
        await saveUwuSettings(env.DB, 'main', valid());
        await resetUwuSettings(env.DB, 'main');
        expect(await rowCount()).toBe(0);
        expect((await getUwuSettings(env.DB, 'main')).faceChance).toBe(25);
    });
});

test('deleting a community deletes its settings', async () => {
    await createCommunity(env.DB, 'main');
    await getUwuSettings(env.DB, 'main');
    await env.DB.prepare('DELETE FROM communities WHERE id = ?').bind('main').run();
    expect(await rowCount()).toBe(0);
});
