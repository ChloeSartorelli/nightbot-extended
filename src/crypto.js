// Small crypto helpers shared by the bot and the portal.

export async function sha256Hex(value) {
    const data = new TextEncoder().encode(value);
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
    return digest.toHex();
}

// Random bytes as lowercase hex, for example 32 bytes -> 64 characters.
export function randomHex(byteLength) {
    return crypto.getRandomValues(new Uint8Array(byteLength)).toHex();
}

// Community secrets are 32 random bytes as hex: always 64 characters.
// The WAF rule in docs/00_setup.md, step k, depends on this length. It checks for path length 69 ("/" + 64 + "/run").
const SECRET_BYTES = 32;
export const SECRET_LENGTH = SECRET_BYTES * 2;

export function randomSecret() {
    return randomHex(SECRET_BYTES);
}

// Session and invite tokens are 32 random bytes as unpadded base64url: always 43 characters.
const TOKEN_BYTES = 32;
export const TOKEN_SOURCE = '[A-Za-z0-9_-]{43}';
export const TOKEN_PATTERN = new RegExp(`^${TOKEN_SOURCE}$`);

export function randomToken() {
    return randomBase64Url(TOKEN_BYTES);
}

// Random bytes as unpadded base64url, for example 32 bytes -> 43 characters.
export function randomBase64Url(byteLength) {
    return toBase64Url(crypto.getRandomValues(new Uint8Array(byteLength)));
}

export function toBase64Url(bytes) {
    return bytes.toBase64({ alphabet: 'base64url', omitPadding: true });
}

// Reversible encryption for secrets that the Worker must use later, such as Twitch tokens.
// AES-GCM with a 256-bit key. `keyBase64` is 32 random bytes as base64.
// `context` is authenticated but not stored, so a ciphertext fails to decrypt in another context.
// Stored format: v1.<iv>.<ciphertext>, both as unpadded base64url.
const ENCRYPTION_VERSION = 'v1';
const ENCRYPTION_KEY_BYTES = 32; // src/client/make-key.js makes keys of this size.
const IV_BYTES = 12;

async function importEncryptionKey(keyBase64) {
    if (typeof keyBase64 !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(keyBase64)) {
        throw new Error('The encryption key is not valid base64.');
    }
    const keyBytes = Uint8Array.fromBase64(keyBase64);
    if (keyBytes.length !== ENCRYPTION_KEY_BYTES) {
        throw new Error(`The encryption key must be ${ENCRYPTION_KEY_BYTES} bytes.`);
    }
    return crypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

// Returns the encrypted text. Throws if the key is not valid.
export async function encryptText(keyBase64, plaintext, context) {
    const key = await importEncryptionKey(keyBase64);
    const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
    const encrypted = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(context) },
        key,
        new TextEncoder().encode(plaintext)
    );
    return `${ENCRYPTION_VERSION}.${toBase64Url(iv)}.${toBase64Url(new Uint8Array(encrypted))}`;
}

// Returns the plain text. Throws if the key is not valid, the format is wrong, or the text
// was changed or was made with another key or context.
export async function decryptText(keyBase64, ciphertext, context) {
    const key = await importEncryptionKey(keyBase64);
    const parts = String(ciphertext).split('.');
    if (parts.length !== 3 || parts[0] !== ENCRYPTION_VERSION) {
        throw new Error('The encrypted text has the wrong format.');
    }
    let iv;
    let data;
    try {
        iv = Uint8Array.fromBase64(parts[1], { alphabet: 'base64url' });
        data = Uint8Array.fromBase64(parts[2], { alphabet: 'base64url' });
    } catch {
        throw new Error('The encrypted text has the wrong format.');
    }
    if (iv.length !== IV_BYTES) {
        throw new Error('The encrypted text has the wrong format.');
    }
    const decrypted = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(context) },
        key,
        data
    );
    return new TextDecoder().decode(decrypted);
}
