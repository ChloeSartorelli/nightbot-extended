import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { env } from 'cloudflare:workers';
import {
    PAGE_SIZE,
    addQuote,
    cleanText,
    deleteQuote,
    formatRule,
    getQuote,
    getRandomQuote,
    listQuotes,
    updateQuoteText,
} from '../../../src/features/quotes/store.js';
import { createCommunity } from '../../helpers/communities.js';

// The clock is fixed, so the year that is added to a quote is known.
beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-06-15T00:00:00Z'));
});

afterEach(() => {
    vi.useRealTimers();
});

async function setup() {
    const db = env.DB;
    const a = await createCommunity(db, 'a');
    const b = await createCommunity(db, 'b');
    return { db, a: a.id, b: b.id };
}

async function addMany(db, communityId, count, prefix = 'quote') {
    for (let i = 1; i <= count; i++) {
        await addQuote(db, communityId, `${prefix} ${i}`, 'Adder');
    }
}

test('cleanText trims and collapses whitespace', () => {
    expect(cleanText('  hello \t\n  there  ')).toEqual({ ok: true, text: '"hello there" - 2026' });
});

test('cleanText rejects empty text', () => {
    for (const value of ['', '   ', '\n\t', null, undefined]) {
        const result = cleanText(value);
        expect(result.ok).toBe(false);
        expect(result.code).toBe('empty');
    }
});

// The wrapping adds 9 characters: two quotation marks and " - 2026".
const WRAPPING_LENGTH = 9;

test('cleanText checks the length of the saved text', () => {
    const fits = 300 - WRAPPING_LENGTH;
    expect(cleanText('x'.repeat(fits)).ok).toBe(true);
    expect(cleanText('🎉'.repeat(fits)).ok).toBe(true);
    const tooLong = cleanText('🎉'.repeat(fits + 1));
    expect(tooLong.code).toBe('too_long');
    expect(tooLong.error).toBe('That quote is too long (max 300 characters, including any quotation marks and year that are added).');
});

test('cleanText counts the year added to a quote in quotation marks', () => {
    expect(cleanText(`"${'x'.repeat(300 - 2 - 7)}"`).ok).toBe(true);
    expect(cleanText(`"${'x'.repeat(300 - 2 - 7 + 1)}"`).code).toBe('too_long');
});

test('cleanText saves a quote with an attribution as typed, up to 300 code points', () => {
    const typed = `"${'x'.repeat(300 - 2 - 6)}" - Aly`;
    expect(Array.from(typed).length).toBe(300);
    expect(cleanText(typed)).toEqual({ ok: true, text: typed });
    expect(cleanText(typed + 'y').code).toBe('too_long');
});

test('formatRule uses the current year in New Zealand in its examples', () => {
    vi.setSystemTime(new Date('2030-12-31T11:30:00Z'));
    const rule = formatRule();
    expect(rule).toContain('Kia ora is saved as "Kia ora" - 2031.');
    expect(rule).toContain('such as "Kia ora" - Aroha, 2031.');
});

describe('cleanText formatting', () => {
    const textOf = (typed) => cleanText(typed).text;

    test('text with no quotation mark is wrapped and gets the year', () => {
        expect(textOf('this is the quote')).toBe('"this is the quote" - 2026');
    });

    test('a whole quote in straight quotation marks gets the year', () => {
        expect(textOf('"this is the quote"')).toBe('"this is the quote" - 2026');
    });

    test('a whole quote in curly quotation marks gets the year', () => {
        expect(textOf('\u201cthis is the quote\u201d')).toBe('\u201cthis is the quote\u201d - 2026');
    });

    test('mixed straight and curly marks count as a whole quote', () => {
        expect(textOf('\u201cthis is the quote"')).toBe('\u201cthis is the quote" - 2026');
    });

    test('a quote with an attribution is left as typed', () => {
        expect(textOf('"this is the quote" - Aly, 2026')).toBe('"this is the quote" - Aly, 2026');
        expect(textOf('\u201cthis is the quote\u201d - Aly')).toBe('\u201cthis is the quote\u201d - Aly');
    });

    test('text that starts with a mark but has no closing mark is left as typed', () => {
        expect(textOf('"unfinished')).toBe('"unfinished');
        expect(textOf('"')).toBe('"');
    });

    test('two marks and nothing else get the year', () => {
        expect(textOf('""')).toBe('"" - 2026');
    });

    test('a mark in the middle or at the end does not stop the wrapping', () => {
        expect(textOf('he said "hi"')).toBe('"he said "hi"" - 2026');
    });

    test('saved text goes through cleanText again unchanged', () => {
        for (const typed of ['plain', '"whole"', '"with attribution" - Aly', '"unfinished', '""']) {
            const once = textOf(typed);
            expect(textOf(once), typed).toBe(once);
        }
        expect(textOf('"x" - 2026')).toBe('"x" - 2026');
    });

    test('the year is the year in New Zealand', () => {
        // 11:30 UTC on 31 December is already 2027 in New Zealand.
        vi.setSystemTime(new Date('2026-12-31T11:30:00Z'));
        expect(textOf('hello')).toBe('"hello" - 2027');
        vi.setSystemTime(new Date('2026-12-31T10:30:00Z'));
        expect(textOf('hello')).toBe('"hello" - 2026');
    });
});

test('addQuote numbers quotes from 1 in each community', async () => {
    const { db, a, b } = await setup();
    expect(await addQuote(db, a, 'one', 'Amy')).toEqual({ ok: true, num: 1 });
    expect(await addQuote(db, a, 'two', 'Amy')).toEqual({ ok: true, num: 2 });
    expect(await addQuote(db, b, 'first in b', null)).toEqual({ ok: true, num: 1 });
});

test('addQuote stores the cleaned text and the author', async () => {
    const { db, a } = await setup();
    await addQuote(db, a, '  spaced   out ', 'Amy');
    const stored = await getQuote(db, a, 1);
    expect(stored.text).toBe('"spaced out" - 2026');
    expect(stored.addedBy).toBe('Amy');
    expect(stored.createdAt).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
});

test('addQuote rejects bad text and stores nothing', async () => {
    const { db, a } = await setup();
    expect((await addQuote(db, a, '  ', 'Amy')).code).toBe('empty');
    expect((await addQuote(db, a, 'x'.repeat(301), 'Amy')).code).toBe('too_long');
    expect((await listQuotes(db, a)).quotes.length).toBe(0);
});

test('addQuote reuses the number of a deleted highest quote, but not one in the middle', async () => {
    const { db, a } = await setup();
    await addMany(db, a, 3);
    await deleteQuote(db, a, 2);
    expect((await addQuote(db, a, 'four', null)).num).toBe(4);
    await deleteQuote(db, a, 4);
    expect((await addQuote(db, a, 'again', null)).num).toBe(4);
});

test('special characters and SQL are stored as plain text', async () => {
    const { db, a } = await setup();
    const text = `Kia ora, whānau & friends #1 + "test" 🎉 '); DROP TABLE quotes; --`;
    await addQuote(db, a, text, null);
    expect((await getQuote(db, a, 1)).text).toBe(`"${text}" - 2026`);
});

test('getQuote is scoped by community and returns null when missing', async () => {
    const { db, a, b } = await setup();
    await addQuote(db, a, 'in a', null);
    expect(await getQuote(db, b, 1)).toBe(null);
    expect(await getQuote(db, a, 2)).toBe(null);
});

test('getRandomQuote picks from the community only, and returns null when empty', async () => {
    const { db, a, b } = await setup();
    expect(await getRandomQuote(db, a)).toBe(null);
    await addMany(db, a, 3);
    await addQuote(db, b, 'in b', null);
    const seen = new Set();
    for (let i = 0; i < 100; i++) {
        seen.add((await getRandomQuote(db, a)).text);
    }
    expect([...seen].sort()).toEqual(['"quote 1" - 2026', '"quote 2" - 2026', '"quote 3" - 2026']);
});

test('getRandomQuote with a search picks only matching quotes, in the community only', async () => {
    const { db, a, b } = await setup();
    await addQuote(db, a, 'Red apple', null);
    await addQuote(db, a, 'green pear', null);
    await addQuote(db, a, 'red BUS', null);
    await addQuote(db, b, 'red in b', null);
    const seen = new Set();
    for (let i = 0; i < 100; i++) {
        seen.add((await getRandomQuote(db, a, 'red')).text);
    }
    expect([...seen].sort()).toEqual(['"Red apple" - 2026', '"red BUS" - 2026']);
    expect(await getRandomQuote(db, a, 'nothing')).toBe(null);
});

test('getRandomQuote search treats %, _ and backslash literally', async () => {
    const { db, a } = await setup();
    await addQuote(db, a, '1000 sure', null);
    await addQuote(db, a, 'axb', null);
    expect(await getRandomQuote(db, a, '%')).toBe(null);
    expect(await getRandomQuote(db, a, 'a_b')).toBe(null);
    expect(await getRandomQuote(db, a, '\\')).toBe(null);
    await addQuote(db, a, '100% sure', null);
    expect((await getRandomQuote(db, a, '0%')).text).toBe('"100% sure" - 2026');
});

test('listQuotes returns quotes in number order, in one community', async () => {
    const { db, a, b } = await setup();
    await addMany(db, a, 3);
    await addQuote(db, b, 'in b', null);
    const result = await listQuotes(db, a);
    expect(result.quotes.map((q) => q.num)).toEqual([1, 2, 3]);
    expect(result.page).toBe(1);
    expect(result.hasPrevious).toBe(false);
    expect(result.hasNext).toBe(false);
});

test('listQuotes pages 50 at a time', async () => {
    const { db, a } = await setup();
    await addMany(db, a, 2 * PAGE_SIZE + 20);

    const first = await listQuotes(db, a, { page: 1 });
    expect(first.quotes.length).toBe(50);
    expect(first.quotes[0].num).toBe(1);
    expect(first.hasPrevious).toBe(false);
    expect(first.hasNext).toBe(true);

    const second = await listQuotes(db, a, { page: 2 });
    expect(second.quotes[0].num).toBe(51);
    expect(second.hasPrevious).toBe(true);
    expect(second.hasNext).toBe(true);

    const third = await listQuotes(db, a, { page: 3 });
    expect(third.quotes.length).toBe(20);
    expect(third.hasNext).toBe(false);

    const beyond = await listQuotes(db, a, { page: 4 });
    expect(beyond.quotes.length).toBe(0);
    expect(beyond.hasPrevious).toBe(true);
});

test('exactly one full page has no next page', async () => {
    const { db, a } = await setup();
    await addMany(db, a, PAGE_SIZE);
    expect((await listQuotes(db, a)).hasNext).toBe(false);
});

test('listQuotes treats a bad page number as page 1', async () => {
    const { db, a } = await setup();
    await addMany(db, a, 2);
    for (const page of [0, -1, 1.5, NaN, '2', undefined]) {
        expect((await listQuotes(db, a, { page })).page, String(page)).toBe(1);
    }
});

test('listQuotes search is a case-insensitive substring match', async () => {
    const { db, a } = await setup();
    await addQuote(db, a, 'Hello World', null);
    await addQuote(db, a, 'say HELLO again', null);
    await addQuote(db, a, 'goodbye', null);
    const result = await listQuotes(db, a, { search: 'hello' });
    expect(result.quotes.map((q) => q.num)).toEqual([1, 2]);
    expect((await listQuotes(db, a, { search: 'o wor' })).quotes.length).toBe(1);
    expect((await listQuotes(db, a, { search: 'nothing' })).quotes.length).toBe(0);
});

test('listQuotes search treats %, _ and backslash literally', async () => {
    const { db, a } = await setup();
    for (const text of ['100% sure', '1000 sure', 'a_b', 'axb', 'back\\slash', 'backXslash']) {
        await addQuote(db, a, text, null);
    }
    const texts = async (search) => (await listQuotes(db, a, { search })).quotes.map((q) => q.text);
    expect(await texts('%')).toEqual(['"100% sure" - 2026']);
    expect(await texts('0%')).toEqual(['"100% sure" - 2026']);
    expect(await texts('_')).toEqual(['"a_b" - 2026']);
    expect(await texts('a_b')).toEqual(['"a_b" - 2026']);
    expect(await texts('\\')).toEqual(['"back\\slash" - 2026']);
    expect(await texts("'; DROP TABLE quotes; --")).toEqual([]);
});

test('searches collapse whitespace, to match how quotes are stored', async () => {
    const { db, a } = await setup();
    await addQuote(db, a, 'big   red bus', null);
    expect((await listQuotes(db, a, { search: 'red \t  bus' })).quotes.map((q) => q.text)).toEqual(['"big red bus" - 2026']);
    expect((await getRandomQuote(db, a, '  big  red ')).text).toBe('"big red bus" - 2026');
});

test('listQuotes search and paging work together, in one community', async () => {
    const { db, a, b } = await setup();
    await addMany(db, a, 60, 'match');
    await addMany(db, a, 5, 'other');
    await addMany(db, b, 5, 'match');
    const first = await listQuotes(db, a, { search: 'match', page: 1 });
    expect(first.quotes.length).toBe(50);
    expect(first.hasNext).toBe(true);
    const second = await listQuotes(db, a, { search: 'match', page: 2 });
    expect(second.quotes.length).toBe(10);
    expect(second.hasNext).toBe(false);
});

test('updateQuoteText changes the text and keeps the number and author', async () => {
    const { db, a } = await setup();
    await addQuote(db, a, 'old', 'Amy');
    expect(await updateQuoteText(db, a, 1, '  new   text ')).toEqual({ ok: true });
    const stored = await getQuote(db, a, 1);
    expect(stored.num).toBe(1);
    expect(stored.text).toBe('"new text" - 2026');
    expect(stored.addedBy).toBe('Amy');
});

test('updateQuoteText validates the text like addQuote does', async () => {
    const { db, a } = await setup();
    await addQuote(db, a, 'keep', null);
    expect((await updateQuoteText(db, a, 1, ' ')).code).toBe('empty');
    expect((await updateQuoteText(db, a, 1, 'x'.repeat(300))).code).toBe('too_long');
    expect((await getQuote(db, a, 1)).text).toBe('"keep" - 2026');
});

test('updateQuoteText reports a missing quote, and never touches another community', async () => {
    const { db, a, b } = await setup();
    await addQuote(db, b, 'in b', null);
    const result = await updateQuoteText(db, a, 1, 'hijack');
    expect(result.ok).toBe(false);
    expect(result.code).toBe('not_found');
    expect((await getQuote(db, b, 1)).text).toBe('"in b" - 2026');
});

test('deleteQuote deletes one quote, in one community, and does not renumber', async () => {
    const { db, a, b } = await setup();
    await addMany(db, a, 3);
    await addQuote(db, b, 'in b', null);
    expect(await deleteQuote(db, a, 2)).toBe(true);
    expect(await deleteQuote(db, a, 2)).toBe(false);
    expect((await listQuotes(db, a)).quotes.map((q) => q.num)).toEqual([1, 3]);
    expect(await deleteQuote(db, a, 99)).toBe(false);
    expect((await listQuotes(db, b)).quotes.length).toBe(1);
});

// Longer than the 50 byte limit of a LIKE pattern in D1.
const LONG_TEXT = 'abcdefghij'.repeat(12);

test('getRandomQuote search works with a search longer than 50 bytes', async () => {
    const { db, a } = await setup();
    await addQuote(db, a, LONG_TEXT, null);
    expect((await getRandomQuote(db, a, LONG_TEXT.slice(10, 110))).text).toBe(`"${LONG_TEXT}" - 2026`);
    expect(await getRandomQuote(db, a, LONG_TEXT.slice(10, 110) + 'x')).toBe(null);
});

test('listQuotes search works with a search longer than 50 bytes', async () => {
    const { db, a } = await setup();
    await addQuote(db, a, LONG_TEXT, null);
    const texts = async (search) => (await listQuotes(db, a, { search })).quotes.map((q) => q.text);
    expect(await texts(LONG_TEXT.slice(10, 110))).toEqual([`"${LONG_TEXT}" - 2026`]);
    expect(await texts(LONG_TEXT.slice(10, 110) + 'x')).toEqual([]);
});
