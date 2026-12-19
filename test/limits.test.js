import { describe, expect, test } from 'vitest';
import { CHANNELS_WARNING_AT, CLIP_ACCOUNTS_PER_RUN, CLIP_ACCOUNTS_WARNING_AT, MAX_CHANNELS_PER_RUN, capacityLevel } from '../src/limits.js';

describe('capacityLevel', () => {
    const limits = { warningAt: 90, limit: 100 };

    test.each([
        [0, null],
        [89, null],
        [90, 'near'],
        [99, 'near'],
        [100, 'near'],
        [101, 'reached'],
    ])('a count of %i gives %s', (count, level) => {
        expect(capacityLevel(count, limits)).toBe(level);
    });
});

test.each([
    ['channels', CHANNELS_WARNING_AT, MAX_CHANNELS_PER_RUN],
    ['clip accounts', CLIP_ACCOUNTS_WARNING_AT, CLIP_ACCOUNTS_PER_RUN],
])('the %s warning starts above 0 and below the limit', (name, warningAt, limit) => {
    expect(warningAt).toBeGreaterThan(0);
    expect(warningAt).toBeLessThan(limit);
});
