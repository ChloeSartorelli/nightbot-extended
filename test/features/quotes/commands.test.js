import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { env } from 'cloudflare:workers';
import { InvalidUsageError } from '../../../src/features/errors.js';
import { commands } from '../../../src/features/quotes/commands.js';
import { formatRule } from '../../../src/features/quotes/store.js';
import { createCommunity } from '../../helpers/communities.js';

// The community that the actions run for. Each test sets it with createCommunity.
let COMMUNITY;

async function insert(num, text, addedBy = null) {
    await env.DB
        .prepare('INSERT INTO quotes (community_id, num, text, added_by) VALUES (?, ?, ?, ?)')
        .bind(COMMUNITY.id, num, text, addedBy)
        .run();
}

async function storedAuthors() {
    const { results } = await env.DB.prepare('SELECT added_by FROM quotes ORDER BY num').all();
    return results.map((row) => row.added_by);
}

// The clock is fixed, so the year that is added to a quote is known.
beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-06-15T00:00:00Z'));
});

afterEach(() => {
    vi.useRealTimers();
});

function run(action, query, user = null) {
    return commands[action].run({ db: env.DB, community: COMMUNITY, params: new URLSearchParams(query), user });
}

describe('modOnly', () => {
    test('everyone can read quotes, and only moderators can add, edit, or delete', () => {
        expect(commands.quote.modOnly).toBe(false);
        expect(commands.addquote.modOnly).toBe(true);
        expect(commands.editquote.modOnly).toBe(true);
        expect(commands.delquote.modOnly).toBe(true);
    });
});

describe('quote', () => {
    test('an empty store says there are no quotes', async () => {
        COMMUNITY = await createCommunity(env.DB, 'main');
        expect(await run('quote', {})).toBe('No quotes yet.');
    });

    test('a number replies with the number and text, without the author', async () => {
        COMMUNITY = await createCommunity(env.DB, 'main');
        await insert(2, 'second', 'Bob');
        const reply = await run('quote', { id: '2' });
        expect(reply).toBe('#2: second');
    });

    test.each([[' 3 '], ['#3']])('the number %j is read as 3', async (id) => {
        COMMUNITY = await createCommunity(env.DB, 'main');
        await insert(3, 'third');
        expect(await run('quote', { id })).toBe('#3: third');
    });

    test('a missing number with no quote containing it replies "No matching quote found."', async () => {
        COMMUNITY = await createCommunity(env.DB, 'main');
        await insert(1, 'nothing here');
        expect(await run('quote', { id: '5' })).toBe('No matching quote found.');
        expect(await run('quote', { id: '#5' })).toBe('No matching quote found.');
    });

    test('a missing number falls back to a quote that contains it', async () => {
        COMMUNITY = await createCommunity(env.DB, 'main');
        await insert(1, 'it was 420 degrees');
        expect(await run('quote', { id: '420' })).toBe('#1: it was 420 degrees');
    });

    test('a number that exists wins over a quote that contains it', async () => {
        COMMUNITY = await createCommunity(env.DB, 'main');
        await insert(1, 'see quote 2');
        await insert(2, 'second');
        expect(await run('quote', { id: '2' })).toBe('#2: second');
    });

    test('text replies with a quote that contains it, ignoring case', async () => {
        COMMUNITY = await createCommunity(env.DB, 'main');
        await insert(1, 'I like Cabbage soup', 'Bob');
        await insert(2, 'carrots');
        expect(await run('quote', { id: 'cabbage' })).toBe('#1: I like Cabbage soup');
    });

    test('text with extra spaces still matches the stored text', async () => {
        COMMUNITY = await createCommunity(env.DB, 'main');
        await insert(1, 'big red bus');
        expect(await run('quote', { id: 'red   bus' })).toBe('#1: big red bus');
        expect(await run('quote', { id: 'red   car' })).toBe('No matching quote found.');
    });

    test('text picks at random among the quotes that contain it', async () => {
        COMMUNITY = await createCommunity(env.DB, 'main');
        await insert(1, 'cat one');
        await insert(2, 'dog');
        await insert(3, 'cat two');
        const seen = new Set();
        for (let i = 0; i < 50; i++) {
            seen.add(await run('quote', { id: 'cat' }));
        }
        expect([...seen].sort()).toEqual(['#1: cat one', '#3: cat two']);
    });

    test.each([['cabbage'], ['0'], ['-1'], ['1.5'], ['1 2'], ['99999999999999999999'], ['#'], ['##1']])('the text %j with no match replies "No matching quote found."', async (id) => {
        COMMUNITY = await createCommunity(env.DB, 'main');
        await insert(1, 'nothing here');
        expect(await run('quote', { id })).toBe('No matching quote found.');
    });

    test.each([[{}], [{ id: '' }]])('no number (%j) replies with a quote', async (query) => {
        COMMUNITY = await createCommunity(env.DB, 'main');
        await insert(1, 'only');
        expect(await run('quote', query)).toBe('#1: only');
    });

    test('a quote of another community is not seen', async () => {
        COMMUNITY = await createCommunity(env.DB, 'main');
        await createCommunity(env.DB, 'other');
        await env.DB.prepare("INSERT INTO quotes (community_id, num, text) VALUES ('other', 1, 'theirs')").run();
        expect(await run('quote', { id: '1' })).toBe('No matching quote found.');
        expect(await run('quote', { id: 'theirs' })).toBe('No matching quote found.');
        expect(await run('quote', {})).toBe('No quotes yet.');
    });
});

describe('addquote', () => {
    test('the description ends with the format rule for the current year', () => {
        vi.setSystemTime(new Date('2031-06-15T00:00:00Z'));
        expect(commands.addquote.description.endsWith(formatRule())).toBe(true);
        expect(commands.addquote.description).toContain('- 2031');
    });

    const user = { name: 'night', displayName: 'Night' };

    test('replies with the number of the new quote', async () => {
        COMMUNITY = await createCommunity(env.DB, 'main');
        expect(await run('addquote', { text: 'hello there' }, user)).toBe('Added quote #1.');
        expect(await run('addquote', { text: 'again' }, user)).toBe('Added quote #2.');
    });

    test.each([[undefined], [''], ['   ']])('throws InvalidUsageError for empty text %j', async (text) => {
        COMMUNITY = await createCommunity(env.DB, 'main');
        const query = text === undefined ? {} : { text };
        await expect(run('addquote', query, user)).rejects.toThrow(InvalidUsageError);
    });

    test('text that is far too long gets the length message and is not saved', async () => {
        COMMUNITY = await createCommunity(env.DB, 'main');
        const reply = await run('addquote', { text: 'x'.repeat(400) }, user);
        expect(reply).toContain('That quote is too long');
        expect(await storedAuthors()).toEqual([]);
    });

    test('plain text is saved in quotation marks with the year', async () => {
        COMMUNITY = await createCommunity(env.DB, 'main');
        await run('addquote', { text: 'hello there' }, user);
        expect((await env.DB.prepare('SELECT text FROM quotes').first()).text).toBe('"hello there" - 2026');
    });

    test.each([
        ['displayName first', { name: 'night', displayName: 'Night' }, 'Night'],
        ['then name', { name: 'night' }, 'night'],
        ['an empty displayName falls back to name', { name: 'night', displayName: '' }, 'night'],
        ['no name at all', {}, null],
        ['no user header', null, null],
    ])('the author is chosen: %s', async (label, headerUser, expected) => {
        COMMUNITY = await createCommunity(env.DB, 'main');
        await run('addquote', { text: 'a' }, headerUser);
        expect(await storedAuthors()).toEqual([expected]);
    });

    test('a display name longer than 100 code points is cut to 100', async () => {
        COMMUNITY = await createCommunity(env.DB, 'main');
        await run('addquote', { text: 'hi' }, { displayName: '🎉'.repeat(150) });
        expect(await storedAuthors()).toEqual(['🎉'.repeat(100)]);
    });

    test('a display name of exactly 100 code points is kept whole', async () => {
        COMMUNITY = await createCommunity(env.DB, 'main');
        await run('addquote', { text: 'hi' }, { name: 'n'.repeat(100) });
        expect(await storedAuthors()).toEqual(['n'.repeat(100)]);
    });

    test('stores the quote under the community of the caller', async () => {
        COMMUNITY = await createCommunity(env.DB, 'main');
        await createCommunity(env.DB, 'other');
        await run('addquote', { text: 'mine' }, user);
        const { results } = await env.DB.prepare('SELECT community_id, text FROM quotes').all();
        expect(results.map((row) => ({ ...row }))).toEqual([{ community_id: 'main', text: '"mine" - 2026' }]);
    });

    test('the author cannot be set from a query parameter', async () => {
        COMMUNITY = await createCommunity(env.DB, 'main');
        await run('addquote', { text: 'hi', added_by: 'Mallory', user: 'Mallory' }, { name: 'real' });
        expect(await storedAuthors()).toEqual(['real']);
    });
});

describe('editquote', () => {
    async function stored(num) {
        return env.DB.prepare('SELECT text, added_by FROM quotes WHERE community_id = ? AND num = ?').bind(COMMUNITY.id, num).first();
    }

    test('changes the text and keeps the added-by name', async () => {
        COMMUNITY = await createCommunity(env.DB, 'main');
        await insert(3, 'old text', 'Aroha');
        expect(await run('editquote', { text: '3 new text' })).toBe('Edited quote #3.');
        expect(await stored(3)).toEqual({ text: '"new text" - 2026', added_by: 'Aroha' });
    });

    test.each([
        ['#3 new', '"new" - 2026'],
        ['3\tnew', '"new" - 2026'],
    ])('accepts the input %j', async (text, expected) => {
        COMMUNITY = await createCommunity(env.DB, 'main');
        await insert(3, 'old');
        expect(await run('editquote', { text })).toBe('Edited quote #3.');
        expect((await stored(3)).text).toBe(expected);
    });

    test('accepts new text on more than one line', async () => {
        COMMUNITY = await createCommunity(env.DB, 'main');
        await insert(3, 'old');
        expect(await run('editquote', { text: '3 line one\nline two' })).toBe('Edited quote #3.');
        expect((await stored(3)).text).toBe('"line one line two" - 2026');
    });

    test('does not repeat the new text in the reply', async () => {
        COMMUNITY = await createCommunity(env.DB, 'main');
        await insert(1, 'old');
        expect(await run('editquote', { text: '1 Say this' })).not.toContain('Say this');
    });

    test('a missing quote says not found', async () => {
        COMMUNITY = await createCommunity(env.DB, 'main');
        expect(await run('editquote', { text: '9 new' })).toBe('Quote #9 not found.');
    });

    test('does not edit a quote of another community', async () => {
        COMMUNITY = await createCommunity(env.DB, 'main');
        await createCommunity(env.DB, 'other');
        await env.DB.prepare("INSERT INTO quotes (community_id, num, text) VALUES ('other', 1, 'theirs')").run();
        expect(await run('editquote', { text: '1 mine' })).toBe('Quote #1 not found.');
        expect((await env.DB.prepare("SELECT text FROM quotes WHERE community_id = 'other'").first()).text).toBe('theirs');
    });

    test('text that is far too long gets the length message and changes nothing', async () => {
        COMMUNITY = await createCommunity(env.DB, 'main');
        await insert(1, 'old');
        const reply = await run('editquote', { text: `1 ${'a'.repeat(400)}` });
        expect(reply).toContain('That quote is too long');
        expect((await stored(1)).text).toBe('old');
    });

    test.each([[undefined], [''], ['3'], ['abc new text'], ['0 new']])('throws InvalidUsageError for the input %j', async (text) => {
        COMMUNITY = await createCommunity(env.DB, 'main');
        await insert(3, 'old');
        const query = text === undefined ? {} : { text };
        await expect(run('editquote', query)).rejects.toThrow(InvalidUsageError);
        expect((await stored(3)).text).toBe('old');
    });
});

describe('delquote', () => {
    test('replies that the quote was deleted', async () => {
        COMMUNITY = await createCommunity(env.DB, 'main');
        await insert(1, 'one');
        expect(await run('delquote', { id: '1' })).toBe('Deleted quote #1.');
    });

    test.each([[' 3 '], ['#3']])('the number %j is read as 3', async (id) => {
        COMMUNITY = await createCommunity(env.DB, 'main');
        await insert(3, 'three');
        expect(await run('delquote', { id })).toBe('Deleted quote #3.');
    });

    test('a missing quote says not found', async () => {
        COMMUNITY = await createCommunity(env.DB, 'main');
        expect(await run('delquote', { id: '9' })).toBe('Quote #9 not found.');
    });

    test('does not delete a quote of another community', async () => {
        COMMUNITY = await createCommunity(env.DB, 'main');
        await createCommunity(env.DB, 'other');
        await env.DB.prepare("INSERT INTO quotes (community_id, num, text) VALUES ('other', 1, 'theirs')").run();
        expect(await run('delquote', { id: '1' })).toBe('Quote #1 not found.');
        expect((await env.DB.prepare('SELECT COUNT(*) AS total FROM quotes').first()).total).toBe(1);
    });

    test.each([[undefined], [''], ['abc'], ['0'], ['-1'], ['1.5'], ['1 or 1=1'], ['#'], ['##1'], ['9999999999']])('throws InvalidUsageError for the id %j', async (id) => {
        COMMUNITY = await createCommunity(env.DB, 'main');
        await insert(1, 'one');
        const query = id === undefined ? {} : { id };
        await expect(run('delquote', query)).rejects.toThrow(InvalidUsageError);
    });
});
