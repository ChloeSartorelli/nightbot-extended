import { expect, test } from 'vitest';
import { SLUG_PATTERN } from '../../src/portal/slugs.js';

test('a slug is 1 to 32 lowercase letters, digits, and hyphens', () => {
    for (const good of ['a', 'main', 'my-channel-2', '0', 'a'.repeat(32), '-']) {
        expect(SLUG_PATTERN.test(good), good).toBe(true);
    }
    for (const bad of ['', 'UPPER', 'has space', 'a_b', 'a/b', '../x', 'a'.repeat(33), 'a\n', 'é']) {
        expect(SLUG_PATTERN.test(bad), JSON.stringify(bad)).toBe(false);
    }
});
