import { beforeEach, describe, expect, test } from 'vitest';
import '../../src/client/focus.js';

// Sends the event that htmx sends on the swapped element when a swap has settled.
function settle(detail = { boosted: true }) {
    document.body.dispatchEvent(new CustomEvent('htmx:afterSettle', { bubbles: true, detail }));
}

beforeEach(() => {
    document.body.innerHTML = '';
});

describe('focus after a boosted page swap', () => {
    test('moves focus to the flash message', () => {
        document.body.innerHTML = '<main><div class="flash success" role="status" tabindex="-1">Saved.</div><h1>Title</h1></main>';
        settle();
        expect(document.activeElement).toBe(document.querySelector('.flash'));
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

    test('does nothing when the page has no main element', () => {
        document.body.innerHTML = '<button id="b">B</button>';
        document.getElementById('b').focus();
        settle();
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
