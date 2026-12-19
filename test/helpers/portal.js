// Test helpers for the portal.
import { expect } from 'vitest';
import { env as workerEnv } from 'cloudflare:workers';
import { createPortal } from '../../src/portal/index.js';
import { createSession } from '../../src/portal/auth/sessions.js';
import { makeUser } from './users.js';

const defaultPortal = createPortal();

// 32 bytes as base64. A test key only.
export const TEST_ENCRYPTION_KEY = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=';

export const ADMIN_ORIGIN = 'https://admin.example.com';

export function makePortalEnv(overrides = {}) {
    return {
        DB: workerEnv.DB,
        ADMIN_HOST: 'admin.example.com',
        BOT_HOST: 'bot.example.com',
        OWNER_IDS: '',
        TWITCH_CLIENT_ID: 'twitch-client',
        TWITCH_CLIENT_SECRET: 'twitch-client-secret',
        DISCORD_CLIENT_ID: 'discord-client',
        DISCORD_CLIENT_SECRET: 'discord-client-secret',
        TOKEN_ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
        ...overrides,
    };
}

let nextProviderId = 1000;

// Creates a user with a session. Options: owner, roles ({ communityId: role }).
// Returns { user, cookie, token } where `cookie` is a Cookie header value.
export async function signIn(env, { name = 'Person', provider = 'twitch', owner = false, roles = {} } = {}) {
    const user = await makeUser(env.DB, provider, String(nextProviderId++), name, { owner });
    for (const [communityId, role] of Object.entries(roles)) {
        await env.DB
            .prepare('INSERT INTO community_roles (community_id, user_id, role) VALUES (?, ?, ?)')
            .bind(communityId, user.id, role)
            .run();
    }
    const token = await createSession(env.DB, user.id);
    return { user, cookie: `__Host-session=${token}`, token };
}

// Sends a request to the portal. `form` is an object of POST fields.
// `features` replaces the feature registry (an object of id -> feature).
export async function send(env, method, path, { cookie, form, origin = ADMIN_ORIGIN, headers = {}, features } = {}) {
    const init = { method, headers: { ...headers } };
    if (cookie) {
        init.headers.Cookie = cookie;
    }
    if (method === 'POST') {
        if (origin) {
            init.headers.Origin = origin;
        }
        init.headers['Content-Type'] = 'application/x-www-form-urlencoded';
        init.body = new URLSearchParams(form ?? {}).toString();
    }
    const portal = features === undefined ? defaultPortal : createPortal(features);
    const response = await portal.fetch(new Request(`${ADMIN_ORIGIN}${path}`, init), env);
    return { response, body: await response.text() };
}

export const get = (env, path, options) => send(env, 'GET', path, options);
export const post = (env, path, options) => send(env, 'POST', path, options);

export async function count(env, table, where = '1 = 1', ...values) {
    const row = await env.DB.prepare(`SELECT COUNT(*) AS total FROM ${table} WHERE ${where}`).bind(...values).first();
    return row.total;
}

// The flash message markup. `text` must not need escaping.
export const flashHtml = (type, text) => (
    type === 'error'
        ? `<div class="flash error" role="alert" tabindex="-1">${text}</div>`
        : `<div class="flash success" role="status" tabindex="-1">${text}</div>`
);

// Checks that a POST was refused with a redirect to `location`, and that the page there shows an error flash.
// `text` must not need escaping. Returns the page, like followRedirect().
export async function expectErrorRedirect(env, cookie, posted, location, text) {
    const followed = await followRedirect(env, cookie, posted);
    expect(followed.location).toBe(location);
    expect(followed.response.status).toBe(200);
    expect(followed.body).toContain(flashHtml('error', text));
    return followed;
}

// Returns the htmx settings (an object) from the htmx-config meta tag of a page.
export function htmxConfigFrom(body) {
    return JSON.parse(/<meta name="htmx-config" content="([^"]*)"/.exec(body)[1].replaceAll('&quot;', '"'));
}

// Returns the Cookie header value to send after `response`: `cookie` plus the flash cookie the response set.
export function withFlashCookie(cookie, response) {
    const set = response.headers.getSetCookie().find((line) => line.startsWith('__Host-flash=') && !line.includes('Max-Age=0'));
    return set ? [cookie, set.split(';')[0]].filter(Boolean).join('; ') : cookie;
}

// Follows the redirect of a POST response, sending the flash cookie that it set.
// Returns { location, response, body } of the GET, plus `cookie` for the next request.
export async function followRedirect(env, cookie, posted, options = {}) {
    expect(posted.response.status).toBe(303);
    const location = posted.response.headers.get('Location');
    const next = withFlashCookie(cookie, posted.response);
    return { location, cookie: next, ...(await get(env, location, { ...options, cookie: next })) };
}

// Returns the opening tag of the input with this id.
export function inputTag(body, inputId) {
    return new RegExp(`<input [^>]*id="${inputId}"[^>]*>`).exec(body)?.[0] ?? '';
}

// Checks the error summary link to the input, the message next to the input, and the input attributes.
// `message` must be written as it is escaped in the page.
export function expectFieldError(body, { inputId, label, message }) {
    expect(body).toContain(`<a href="#${inputId}">${label}: ${message}</a>`);
    expect(body.match(/id="form-error"/g)).toHaveLength(1);
    expect(body).toContain(`<p class="error" id="${inputId}_error">${message}</p>`);
    const input = inputTag(body, inputId);
    expect(input).toContain('aria-invalid="true"');
    expect(input).toMatch(new RegExp(`aria-describedby="(?:[^" ]+ )*${inputId}_error(?: [^"]+)*"`));
}
