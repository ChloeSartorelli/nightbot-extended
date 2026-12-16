import { expect, test } from 'vitest';
import { SLUG_PATTERN, SLUG_SOURCE } from '../../src/portal/slugs.js';

test('a slug is 1 to 32 lowercase letters, digits, and hyphens', () => {
    for (const good of ['a', 'main', 'my-channel-2', '0', 'a'.repeat(32), '-']) {
        expect(SLUG_PATTERN.test(good), good).toBe(true);
    }
    for (const bad of ['', 'UPPER', 'has space', 'a_b', 'a/b', '../x', 'a'.repeat(33), 'a\n', 'é']) {
        expect(SLUG_PATTERN.test(bad), JSON.stringify(bad)).toBe(false);
    }
});

test('SLUG_SOURCE works in a pattern attribute (v flag) and has the same maximum', () => {
    const attribute = new RegExp(`^(?:${SLUG_SOURCE})$`, 'v');
    expect(attribute.test('my-channel')).toBe(true);
    expect(attribute.test('UPPER')).toBe(false);
    expect(attribute.test('a'.repeat(33))).toBe(false);
});
