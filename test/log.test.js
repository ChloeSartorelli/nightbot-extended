import { afterEach, describe, expect, test, vi } from 'vitest';
import { logCapacityWarning, logFailure } from '../src/log.js';

describe('logCapacityWarning', () => {
    const limits = { warningAt: 90, limit: 100 };

    afterEach(() => {
        vi.restoreAllMocks();
    });

    test('logs nothing when there is room', () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        logCapacityWarning('a-task', 'thing', 89, limits);
        expect(warn).not.toHaveBeenCalled();
    });

    test.each([
        [90, 'thing-limit-near'],
        [100, 'thing-limit-near'],
        [101, 'thing-limit-reached'],
    ])('logs one warning for a count of %i', (count, warning) => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        logCapacityWarning('a-task', 'thing', count, limits);
        expect(warn).toHaveBeenCalledTimes(1);
        expect(JSON.parse(warn.mock.calls[0][0])).toEqual({ task: 'a-task', warning, count, limit: 100 });
    });
});

describe('logFailure', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    test('logs the message, the context, and the error name and message, but not the stack', () => {
        const error = new TypeError('it broke');
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
        logFailure('Something failed', error, { provider: 'twitch' });
        expect(consoleError).toHaveBeenCalledTimes(1);
        expect(consoleError.mock.calls[0]).toEqual(['Something failed', { provider: 'twitch', name: 'TypeError', message: 'it broke' }]);
    });

    test('does not throw when the error is undefined', () => {
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
        expect(() => logFailure('Something failed', undefined)).not.toThrow();
        expect(consoleError.mock.calls).toEqual([['Something failed', { name: undefined, message: undefined }]]);
    });
});
