// Flash messages: a short message that is shown once, at the top of the next page.
// Messages must be short and must never hold secrets or tokens.
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { COOKIE_OPTIONS } from './http.js';

const FLASH_TYPES = ['success', 'error'];

// Sent as __Host-flash.
const FLASH_COOKIE = 'flash';
const FLASH_MAX_AGE_SECONDS = 60;
const FLASH_MAX_LENGTH = 200;

function isFlash(value) {
    return value !== null
        && typeof value === 'object'
        && FLASH_TYPES.includes(value.type)
        && typeof value.text === 'string'
        && value.text !== ''
        && value.text.length <= FLASH_MAX_LENGTH;
}

// Returns { type, text }, with the text cut to the length limit.
// Throws for an unknown type or empty text, because that is a mistake in the code.
export function makeFlash(type, text) {
    const flash = { type, text: String(text).slice(0, FLASH_MAX_LENGTH) };
    if (!isFlash(flash)) {
        throw new Error(`Flash type must be one of ${FLASH_TYPES.join(', ')}, and the text must not be empty.`);
    }
    return flash;
}

// Keeps a message for the next page. Call it before a redirect.
export function setFlash(c, type, text) {
    const flash = makeFlash(type, text);
    setCookie(c, FLASH_COOKIE, JSON.stringify(flash), { ...COOKIE_OPTIONS, maxAge: FLASH_MAX_AGE_SECONDS });
}

// Redirects (303) to `href` with an error message. Use it when a failed action has no field to fix,
// for example a button for a person who no longer exists.
export function redirectWithError(c, href, text) {
    setFlash(c, 'error', text);
    return c.redirect(href, 303);
}

// Shows a message on the page that this request renders. Use it when a POST renders a page and does not redirect.
// It replaces a message from the cookie.
export function flashNow(c, type, text) {
    c.set('flash', makeFlash(type, text));
}

// Tells the browser to delete the flash cookie.
export function clearFlash(c) {
    deleteCookie(c, FLASH_COOKIE, COOKIE_OPTIONS);
}

// Returns { type, text } or null. A message from the cookie is deleted, so it shows once.
// A missing or malformed cookie gives null.
export function takeFlash(c) {
    const raw = getCookie(c, FLASH_COOKIE, 'host');
    if (raw !== undefined) {
        clearFlash(c);
    }
    const now = c.get('flash');
    if (now) {
        return now;
    }
    if (raw === undefined) {
        return null;
    }
    try {
        const flash = JSON.parse(raw);
        return isFlash(flash) ? { type: flash.type, text: flash.text } : null;
    } catch {
        return null;
    }
}
