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
