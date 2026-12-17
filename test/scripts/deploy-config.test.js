import { describe, expect, test } from 'vitest';
// Vite reads the file, because the workerd file system has no repo files.
import template from '../../wrangler.jsonc?raw';
import { PLACEHOLDERS, buildDeployConfig } from '../../scripts/deploy-config.js';

const DATABASE_ID = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const GOOD_ENV = { D1_DATABASE_ID: DATABASE_ID, ADMIN_HOST: 'admin.streams.test', BOT_HOST: 'bot.streams.test' };
const GOOD_VALUES = {
    D1_DATABASE_ID: [DATABASE_ID, 1],
    ADMIN_HOST: ['admin.streams.test', 2],
    BOT_HOST: ['bot.streams.test', 2],
};

function occurrences(text, part) {
    return text.split(part).length - 1;
}

test('the committed wrangler.jsonc holds each placeholder the expected number of times', () => {
    for (const { text, count } of PLACEHOLDERS) {
        expect(occurrences(template, text), text).toBe(count);
    }
});

test('the committed wrangler.jsonc does not set OWNER_IDS', () => {
    expect(template).not.toContain('OWNER_IDS');
});

test('buildDeployConfig replaces every placeholder', () => {
    const result = buildDeployConfig(template, GOOD_ENV);
    for (const { text } of PLACEHOLDERS) {
        expect(result, text).not.toContain(text);
    }
    for (const [value, count] of Object.values(GOOD_VALUES)) {
        expect(occurrences(result, `"${value}"`), value).toBe(count);
    }
});

test('buildDeployConfig does not replace a value that looks like another placeholder', () => {
    const result = buildDeployConfig(template, { ...GOOD_ENV, ADMIN_HOST: 'bot.example.com', BOT_HOST: 'admin.example.com' });
    expect(occurrences(result, '"bot.example.com"')).toBe(2);
    expect(occurrences(result, '"admin.example.com"')).toBe(2);
});

describe('buildDeployConfig refuses bad input', () => {
    const badHosts = [
        'https://bot.streams.test',
        'bot.streams.test/path',
        'bot.streams.test:8787',
        'Bot.streams.test',
        'bot.streams.test.',
        'localhost',
        '-bot.streams.test',
        'bot-.streams.test',
        'bo_t.streams.test',
        '.streams.test',
        'bot.streams.test"',
        'bot.streams.test", "x": "y',
        'bot.streams.test,evil.test',
        'bot.streams.test\n',
        ' bot.streams.test',
        'bot.streams.test ',
        'bot streams.test',
        'bot..streams.test',
        '1.2.3.4',
        'bot.streams.123',
        `${'a'.repeat(64)}.streams.test`,
        `${'a.'.repeat(127)}test`,
    ];

    test.each(Object.keys(GOOD_ENV))('%s is missing', (variable) => {
        for (const value of [undefined, '']) {
            const env = { ...GOOD_ENV, [variable]: value };
            expect(() => buildDeployConfig(template, env)).toThrow(variable);
        }
    });

    test.each(badHosts)('a host variable is %j', (host) => {
        expect(() => buildDeployConfig(template, { ...GOOD_ENV, BOT_HOST: host })).toThrow('BOT_HOST');
        expect(() => buildDeployConfig(template, { ...GOOD_ENV, ADMIN_HOST: host })).toThrow('ADMIN_HOST');
    });

    test('a label of 63 characters and a host of 253 characters are accepted', () => {
        const label = 'a'.repeat(63);
        const longest = [label, label, label, 'b'.repeat(61)].join('.');
        expect(longest).toHaveLength(253);
        expect(() => buildDeployConfig(template, { ...GOOD_ENV, BOT_HOST: `${label}.streams.test` })).not.toThrow();
        expect(() => buildDeployConfig(template, { ...GOOD_ENV, BOT_HOST: longest })).not.toThrow();
    });

    test.each([
        'not-an-id',
        '0a1b2c3d4e5f4a6b8c7d9e0f1a2b3c4d',
        `${DATABASE_ID}"`,
        `${DATABASE_ID}\n`,
        ` ${DATABASE_ID}`,
        '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4g',
    ])('D1_DATABASE_ID is %j', (id) => {
        expect(() => buildDeployConfig(template, { ...GOOD_ENV, D1_DATABASE_ID: id })).toThrow('D1_DATABASE_ID');
    });

    test('the two hostnames are equal', () => {
        expect(() => buildDeployConfig(template, { ...GOOD_ENV, BOT_HOST: GOOD_ENV.ADMIN_HOST })).toThrow('different');
    });

    test.each([
        ['D1_DATABASE_ID', 'secret-value-123'],
        ['BOT_HOST', 'https://secret-value.test'],
        ['ADMIN_HOST', 'https://secret-value.test'],
    ])('the error for a bad %s never shows the value', (variable, value) => {
        expect.assertions(2);
        try {
            buildDeployConfig(template, { ...GOOD_ENV, [variable]: value });
        } catch (error) {
            expect(error.message).toContain(variable);
            expect(error.message).not.toContain('secret-value');
        }
    });

    test.each(PLACEHOLDERS)('the template has no $text', ({ text }) => {
        const broken = template.split(text).join('"gone"');
        expect(() => buildDeployConfig(broken, GOOD_ENV)).toThrow('exactly');
    });

    test.each(PLACEHOLDERS)('the template has an extra $text', ({ text }) => {
        expect(() => buildDeployConfig(`${template}\n// ${text}`, GOOD_ENV)).toThrow('exactly');
    });
});
