import { beforeEach, describe, expect, test } from 'vitest';
import '../../src/client/focus.js';

// Sends the event that htmx sends on the swapped element when a swap has settled.
function settle(detail = { boosted: true }) {
    document.body.dispatchEvent(new CustomEvent('htmx:afterSettle', { bubbles: true, detail }));
}

beforeEach(() => {
    document.body.innerHTML = '';
    document.body.removeAttribute('tabindex');
});

describe('focus after a boosted page swap', () => {
    test('moves focus to the flash message', () => {
        document.body.innerHTML = '<main><div id="flash-region" aria-live="polite"><div class="flash success" role="status" tabindex="-1">Saved.</div></div><h1>Title</h1></main>';
        settle();
        expect(document.activeElement).toBe(document.querySelector('.flash'));
    });

    test('ignores an empty flash region', () => {
        document.body.innerHTML = '<main><div id="flash-region" aria-live="polite"></div><h1>Title</h1></main>';
        settle();
        expect(document.activeElement).toBe(document.querySelector('h1'));
    });

    test('moves focus to the error summary when there is no flash message', () => {
        document.body.innerHTML = '<main><h1>Title</h1><div id="form-error" class="error-summary" role="alert" tabindex="-1"><p>Fix these errors and try again:</p></div></main>';
        settle();
        expect(document.activeElement).toBe(document.getElementById('form-error'));
    });

    test('moves focus to the heading when there is no flash message', () => {
        document.body.innerHTML = '<main><h1>Title</h1><p>Text</p></main>';
        settle();
        expect(document.activeElement).toBe(document.querySelector('h1'));
        expect(document.querySelector('h1').getAttribute('tabindex')).toBe('-1');
    });

    test('moves focus to main when there is no heading', () => {
        document.body.innerHTML = '<main><p>Text</p></main>';
        settle();
        expect(document.activeElement).toBe(document.querySelector('main'));
    });

    test('does nothing when the swap is not boosted', () => {
        document.body.innerHTML = '<button id="b">B</button><main><h1>Title</h1></main>';
        document.getElementById('b').focus();
        settle({ boosted: false });
        expect(document.activeElement).toBe(document.getElementById('b'));
    });

    test('focuses the body when the page has no main element, for example a plain-text error', () => {
        document.body.innerHTML = 'Forbidden';
        settle();
        expect(document.activeElement).toBe(document.body);
        expect(document.body.getAttribute('tabindex')).toBe('-1');
    });
});

describe('focus after a full page replaces a partial swap', () => {
    test('moves focus as for a page swap when the swap target is the body, even if the swap is not boosted', () => {
        document.body.innerHTML = '<main><div id="flash-region"></div><h1>Title</h1></main>';
        settle({ boosted: false, target: document.body });
        expect(document.activeElement).toBe(document.querySelector('h1'));
    });
});

describe('focus after a swap of the region of a community page', () => {
    // htmx sends the event on the new region.
    function settleRegion(detail = { boosted: true }) {
        document.getElementById('community-region').dispatchEvent(
            new CustomEvent('htmx:afterSettle', { bubbles: true, detail }),
        );
    }
    const FLASH = '<div class="flash success" tabindex="-1">Saved.</div>';
    const page = ({ flash = '', inner = '' } = {}) => `<main><div id="flash-region">${flash}</div><h1>Name</h1><div id="community-region" data-community-region><nav class="tabs"><ul><li><a href="/x">Features</a></li><li><a id="current" href="/y" aria-current="page">People</a></li></ul></nav><h2 class="visually-hidden">People</h2>${inner}</div></main>`;

    test('moves focus to the current tab link', () => {
        document.body.innerHTML = page({ inner: '<p>Text</p>' });
        settleRegion();
        expect(document.activeElement).toBe(document.getElementById('current'));
        expect(document.getElementById('current').hasAttribute('tabindex')).toBe(false);
    });

    test('moves focus to the flash message first', () => {
        document.body.innerHTML = page({ flash: FLASH, inner: '<div id="form-error" tabindex="-1">Error</div>' });
        settleRegion();
        expect(document.activeElement).toBe(document.querySelector('.flash'));
    });

    test('moves focus to the error summary of the region when there is no flash message', () => {
        document.body.innerHTML = page({ inner: '<div id="form-error" tabindex="-1">Error</div>' });
        settleRegion();
        expect(document.activeElement).toBe(document.getElementById('form-error'));
    });

    test('does nothing when the swap is not boosted', () => {
        document.body.innerHTML = `<button id="b">B</button>${page()}`;
        document.getElementById('b').focus();
        settleRegion({ boosted: false });
        expect(document.activeElement).toBe(document.getElementById('b'));
    });
});

describe('focus after a request that fails', () => {
    // htmx sends these events on the element that made the request (a form).
    function fail(type, elt) {
        elt.dispatchEvent(new CustomEvent(type, { bubbles: true, detail: { elt } }));
    }

    test.each(['htmx:sendError', 'htmx:timeout'])('%s moves focus back to the button of the form when focus was lost', (type) => {
        document.body.innerHTML = '<main><form id="f"><input name="x"><button id="b" type="submit">Save</button></form></main>';
        document.body.focus();
        fail(type, document.getElementById('f'));
        expect(document.activeElement).toBe(document.getElementById('b'));
    });

    test('moves focus to the form when it has no button', () => {
        document.body.innerHTML = '<main><form id="f"><input name="x"></form></main>';
        fail('htmx:sendError', document.getElementById('f'));
        expect(document.activeElement).toBe(document.getElementById('f'));
    });

    test('moves focus back to a link that failed', () => {
        document.body.innerHTML = '<main><a id="a" href="/x">Next</a></main>';
        fail('htmx:timeout', document.getElementById('a'));
        expect(document.activeElement).toBe(document.getElementById('a'));
        expect(document.getElementById('a').hasAttribute('tabindex')).toBe(false);
    });

    test('does nothing when focus is still on an element', () => {
        document.body.innerHTML = '<form id="f"><button id="b">Save</button></form><input id="other">';
        document.getElementById('other').focus();
        fail('htmx:sendError', document.getElementById('f'));
        expect(document.activeElement).toBe(document.getElementById('other'));
    });
});
