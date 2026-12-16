import { expect, test } from 'vitest';
import {
    SECRET_LENGTH,
    TOKEN_PATTERN,
    randomBase64Url,
    randomHex,
    randomSecret,
    randomToken,
    sha256Hex,
    toBase64Url,
} from '../src/crypto.js';

test('sha256Hex returns the lowercase hex SHA-256 digest', async () => {
    expect(await sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(await sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
});

test('randomHex returns two lowercase hex characters per byte, and differs each time', () => {
    const value = randomHex(32);
    expect(value).toMatch(/^[0-9a-f]{64}$/);
    expect(value).not.toBe(randomHex(32));
});

test('randomBase64Url returns 43 URL-safe characters for 32 bytes', () => {
    expect(randomBase64Url(32)).toMatch(/^[A-Za-z0-9_-]{43}$/);
});

test('toBase64Url uses - and _, and no padding', () => {
    expect(toBase64Url(Uint8Array.from([251, 255, 254, 0, 1, 2, 63, 62]))).toBe('-__-AAECPz4');
});

test('randomSecret is SECRET_LENGTH lowercase hex characters, and differs each time', () => {
    const secret = randomSecret();
    expect(secret).toHaveLength(SECRET_LENGTH);
    expect(secret).toMatch(/^[0-9a-f]+$/);
    expect(secret).not.toBe(randomSecret());
});

test('randomToken matches TOKEN_PATTERN, and the pattern rejects other text', () => {
    expect(TOKEN_PATTERN.test(randomToken())).toBe(true);
    expect(randomToken()).not.toBe(randomToken());
    for (const bad of ['', 'short', 'x'.repeat(42), 'x'.repeat(44), `${'x'.repeat(42)}!`, `${'x'.repeat(42)}\n`]) {
        expect(TOKEN_PATTERN.test(bad), JSON.stringify(bad)).toBe(false);
    }
});
