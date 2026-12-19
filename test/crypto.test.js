import { describe, expect, test } from 'vitest';
import {
    SECRET_LENGTH,
    decryptText,
    encryptText,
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

describe('encryptText and decryptText', () => {
    const KEY = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=';
    const OTHER_KEY = 'HxweHRwbGhkYFxYVFBMSERAPDg0MCwoJCAcGBQQDAgE=';

    test('the text comes back unchanged', async () => {
        const encrypted = await encryptText(KEY, 'secret text \u{1F600}', 'clip:main');
        expect(await decryptText(KEY, encrypted, 'clip:main')).toBe('secret text \u{1F600}');
    });

    test('the stored format is v1.<iv>.<ciphertext>, and does not hold the text', async () => {
        const encrypted = await encryptText(KEY, 'plain', 'c');
        expect(encrypted).toMatch(/^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+$/);
        expect(encrypted).not.toContain('plain');
    });

    test('each call uses a new IV', async () => {
        expect(await encryptText(KEY, 'same', 'c')).not.toBe(await encryptText(KEY, 'same', 'c'));
    });

    test('another context fails', async () => {
        const encrypted = await encryptText(KEY, 'text', 'clip:a');
        await expect(decryptText(KEY, encrypted, 'clip:b')).rejects.toThrow();
    });

    test('another key fails', async () => {
        const encrypted = await encryptText(KEY, 'text', 'c');
        await expect(decryptText(OTHER_KEY, encrypted, 'c')).rejects.toThrow();
    });

    test('changed text fails', async () => {
        const [version, iv, data] = (await encryptText(KEY, 'text', 'c')).split('.');
        const flipped = (data[0] === 'A' ? 'B' : 'A') + data.slice(1);
        await expect(decryptText(KEY, `${version}.${iv}.${flipped}`, 'c')).rejects.toThrow();
    });

    test.each([['not encrypted'], ['v2.aaaa.bbbb'], ['v1.aaaa'], ['v1.aaaa.bbbb'], ['v1.!!!.!!!'], ['']])('the format %j fails', async (text) => {
        await expect(decryptText(KEY, text, 'c')).rejects.toThrow();
    });

    test.each([[undefined], [''], ['AAEC'], ['not base64!'], [btoa('x'.repeat(16))], [btoa('x'.repeat(33))]])('the key %j is refused', async (key) => {
        await expect(encryptText(key, 'text', 'c')).rejects.toThrow();
        await expect(decryptText(key, 'v1.aaaa.bbbb', 'c')).rejects.toThrow();
    });
});
