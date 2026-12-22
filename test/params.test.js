import { expect, test } from 'vitest';
import { parsePositiveInt, parseUserId, parseWholeNumber } from '../src/params.js';

test('parsePositiveInt accepts positive whole numbers', () => {
    expect(parsePositiveInt('1')).toBe(1);
    expect(parsePositiveInt('42')).toBe(42);
    expect(parsePositiveInt('#3')).toBe(3);
});

test('parsePositiveInt rejects everything else', () => {
    for (const value of ['', '0', '-1', '1.5', 'abc', '1a', ' 1', '1e3', '+1', '1234567890', '#', '##3', '#0', '# 3', '3#']) {
        expect(parsePositiveInt(value), `value: "${value}"`).toBe(null);
    }
});

test('parseUserId accepts up to 15 digits', () => {
    expect(parseUserId('5')).toBe(5);
    expect(parseUserId('123456789012345')).toBe(123456789012345);
});

test('parseUserId rejects everything else', () => {
    for (const value of ['', 'abc', '-1', '1.5', ' 1', '1 ', '1e3', '+1', '1234567890123456', '#1', null, undefined]) {
        expect(parseUserId(value), String(value)).toBe(null);
    }
});

test('parseWholeNumber accepts up to three digits, and trims spaces', () => {
    expect(parseWholeNumber('0')).toBe(0);
    expect(parseWholeNumber('100')).toBe(100);
    expect(parseWholeNumber(' 7 ')).toBe(7);
    expect(parseWholeNumber('007')).toBe(7);
});

test('parseWholeNumber rejects everything else with null', () => {
    for (const value of ['', ' ', '-1', '1.5', 'abc', '1a', '1e1', '+1', '1000', undefined, null]) {
        expect(parseWholeNumber(value), `value: "${value}"`).toBe(null);
    }
});
