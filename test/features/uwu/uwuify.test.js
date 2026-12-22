import { describe, expect, test } from 'vitest';
import { uwuify } from '../../../src/features/uwu/uwuify.js';

// Settings with no extras, so a test turns on only what it checks.
const BASE = {
    faceChance: 0,
    actionChance: 0,
    uwuChance: 0,
    minPunctuation: 1,
    maxPunctuation: 5,
    faces: ['(face1)', '(face2)'],
    actions: ['huggles', 'glomps'],
    replacements: new Map([['hi', 'hai'], ['you', 'u'], ['uwu', 'UwU']]),
    keepWords: ['long'],
};

// A `random` that returns the queued values in order, then 0.5.
function queue(...values) {
    return () => (values.length > 0 ? values.shift() : 0.5);
}

const make = (overrides = {}) => ({ ...BASE, ...overrides });
const plain = (text, overrides) => uwuify(text, make(overrides), () => 0.99);

describe('letters', () => {
    test('r and l become w', () => {
        expect(plain('really lovely')).toBe('weawwy wovewy');
    });

    test('n before a vowel becomes ny', () => {
        expect(plain('nice banana')).toBe('nyice banyanya');
    });

    test('tt between a vowel and another letter becomes dd', () => {
        expect(plain('butter attack')).toBe('buddew addack');
    });

    test('the text is lowercased and whitespace runs become one space', () => {
        expect(plain('  HELLO \n\t  World  ')).toBe('hewwo wowwd');
    });
});

describe('replacements and kept words', () => {
    test('a replacement is used for the word', () => {
        expect(plain('you')).toBe('u');
    });

    test('a replacement is found when the word has trailing punctuation', () => {
        expect(uwuify('hi,', make(), () => 0.99)).toBe('hai,');
        expect(plain('hi!', { minPunctuation: 1, maxPunctuation: 1 })).toBe('hai!');
    });

    test('a kept word is not changed', () => {
        expect(plain('long really')).toBe('long weawwy');
    });

    test('a kept word wins over a replacement', () => {
        expect(plain('hi', { keepWords: ['hi'] })).toBe('hi');
    });

    test.each([
        ['long, long!', 'long, long!'],
        ['long: (long) "long"', 'long: (long) "long"'],
        ['long-really long\'s long\u2026', 'long-weawwy long\'s long\u2026'],
        ['long1 2long', 'long1 2long'],
    ])('a kept word stays the same next to other characters in %j', (text, expected) => {
        expect(plain(text, { maxPunctuation: 1 })).toBe(expected);
    });

    test('a replacement is found next to other characters', () => {
        expect(plain('(you) you\'re')).toBe('(u) u\'we');
    });

    test('the letters of a replacement are not changed', () => {
        expect(plain('lol', { replacements: new Map([['lol', 'Lulz']]) })).toBe('Lulz');
    });

    test('a list can hold a word with other characters in it', () => {
        expect(plain('well-lit', { keepWords: ['well-lit'] })).toBe('well-lit');
    });

    test('a word such as constructor is not a replacement', () => {
        expect(plain('constructor')).toBe('constwuctow');
    });
});

describe('links', () => {
    test.each([
        ['https://example.com/a?b=1'],
        ['example.com'],
        ['www.example.org/page'],
    ])('%s becomes [link] and is not transformed', (link) => {
        expect(plain(`see ${link} yes`)).toBe('see [link] yes');
    });

    test('links next to other characters, and more than one link', () => {
        expect(plain('see (example.com) and www.example.org, ok', { maxPunctuation: 1 })).toBe('see ([link]) and [link], ok');
        expect(plain('see example.com! "example.com"')).toBe('see [link]! "[link]"');
    });

    test('a link is replaced even with other letters that would change', () => {
        expect(plain('really https://real.example/lol')).toBe('weawwy [link]');
    });
});

describe('punctuation', () => {
    test('a comma stays one comma', () => {
        expect(plain('well, hi', { minPunctuation: 4, maxPunctuation: 4 })).toBe('weww, hai');
    });

    test('other punctuation is repeated between min and max times', () => {
        expect(uwuify('hi!', make({ minPunctuation: 2, maxPunctuation: 4 }), queue(0, 0.99, 0.99, 0.99, 0.99))).toBe('hai!!');
        expect(uwuify('hi!', make({ minPunctuation: 2, maxPunctuation: 4 }), queue(0.99, 0.99, 0.99, 0.99, 0.99))).toBe('hai!!!!');
    });

    test('the whole run of punctuation is repeated', () => {
        expect(plain('hi?!', { minPunctuation: 2, maxPunctuation: 2 })).toBe('hai?!?!');
    });

    test('punctuation after a non-alphanumeric core is not changed', () => {
        expect(plain('(:)!', { minPunctuation: 3, maxPunctuation: 3 })).toBe('(:)!');
    });

    test('a word with digits gets the flourish', () => {
        expect(plain('v2!', { minPunctuation: 2, maxPunctuation: 2 })).toBe('v2!!');
    });
});

describe('letters and numbers in the core', () => {
    test('a core that ends in a Unicode letter gets the flourish', () => {
        expect(plain('café!', { minPunctuation: 2, maxPunctuation: 2 })).toBe('café!!');
    });

    test('a core that ends in a non-Latin letter or number gets the flourish', () => {
        expect(plain('日本!', { minPunctuation: 2, maxPunctuation: 2 })).toBe('日本!!');
        expect(plain('٣!', { minPunctuation: 2, maxPunctuation: 2 })).toBe('٣!!');
    });
});

describe('command prefixes', () => {
    test.each([
        ['!quote 1', 'quote 1'],
        ['/ban someone', 'ban someonye'],
        ['.x', 'x'],
        ['~x', 'x'],
        ['!!/ x', 'x'],
        ['  ~!. /  ban', 'ban'],
    ])('a leading prefix is removed from %j', (text, expected) => {
        expect(plain(text)).toBe(expected);
    });

    test.each([
        ['\u200b!ban', 'ban'],
        ['!\u200b!ban', 'ban'],
        ['\u2060/ban', 'ban'],
        ['\u0001!ban', 'ban'],
    ])('an invisible character does not hide a prefix in %j', (text, expected) => {
        expect(plain(text)).toBe(expected);
    });

    test.each(['/example.com', '.example.com/free', '! .example.com'])('the link in %j is still found', (text) => {
        expect(plain(text)).toBe('[link]');
    });

    test('a prefix in the middle is kept', () => {
        expect(plain('wow !quote')).toBe('wow !quote');
    });

    test('a prefix that a replacement adds is removed', () => {
        expect(plain('bang', { replacements: new Map([['bang', '!ban']]) })).toBe('ban');
        expect(plain('bang there', { replacements: new Map([['bang', '/ban']]) })).toBe('ban thewe');
    });

    test('only prefixes gives an empty result and no add-on', () => {
        expect(uwuify('!!!', make({ faceChance: 100 }), () => 0)).toBe('');
        expect(uwuify('! . ~ /', make({ faceChance: 100 }), () => 0)).toBe('');
    });
});

describe('add-ons', () => {
    test('a face comes first', () => {
        // The roll, then the face pick (0.99 picks the last face).
        expect(uwuify('hi', make({ faceChance: 50 }), queue(0.1, 0.99))).toBe('hai (face2)');
    });

    test('an action is wrapped in stars', () => {
        expect(uwuify('hi', make({ faceChance: 50, actionChance: 50 }), queue(0.9, 0.1, 0))).toBe('hai *huggles*');
    });

    test('UwU or OwO comes last', () => {
        expect(uwuify('hi', make({ uwuChance: 50 }), queue(0.9, 0.9, 0.1, 0))).toBe('hai UwU');
        expect(uwuify('hi', make({ uwuChance: 50 }), queue(0.9, 0.9, 0.1, 0.99))).toBe('hai OwO');
    });

    test('nothing is added when every roll fails', () => {
        expect(uwuify('hi', make({ faceChance: 10, actionChance: 10, uwuChance: 10 }), () => 0.99)).toBe('hai');
    });

    test('a chance of 0 never fires, even when random returns 0', () => {
        expect(uwuify('hi there!', make(), () => 0)).toBe('hai thewe!');
    });

    test('a chance of 100 always fires', () => {
        expect(uwuify('hi', make({ faceChance: 100 }), () => 0.99)).toBe('hai (face2)');
    });

    test('an empty list gives no add-on for its tier', () => {
        expect(uwuify('hi', make({ faceChance: 100, faces: [] }), () => 0)).toBe('hai');
        expect(uwuify('hi', make({ actionChance: 100, actions: [] }), () => 0)).toBe('hai');
    });

    test('a face falls through to the action when the face list is empty', () => {
        expect(uwuify('hi', make({ faceChance: 100, actionChance: 100, faces: [] }), () => 0)).toBe('hai *huggles*');
    });

    test('a word with punctuation can get an add-on after the punctuation, and the end gets one more roll', () => {
        // Rolls: random for repeat count, add-on roll for the word, add-on roll for the end.
        const result = uwuify('hi! there', make({ faceChance: 50, minPunctuation: 1, maxPunctuation: 1 }), queue(0, 0.1, 0, 0.9, 0.9, 0.9));
        expect(result).toBe('hai! (face1) thewe');
    });

    test('the end roll adds an add-on after the last word', () => {
        expect(uwuify('hi there', make({ faceChance: 50 }), queue(0.1, 0))).toBe('hai thewe (face1)');
    });
});
