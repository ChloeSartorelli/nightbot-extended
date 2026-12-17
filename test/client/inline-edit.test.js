import { beforeEach, describe, expect, test } from 'vitest';
import '../../src/client/inline-edit.js';

// Sends the event that htmx sends on the new element when a swap has settled.
function settle(element, detail = {}) {
    element.dispatchEvent(new CustomEvent('htmx:afterSettle', { bubbles: true, detail }));
}

const editRow = '<tr data-inline-row><td><input id="i" data-inline-input form="f"></td><td><form id="f"><button type="submit">Save</button></form></td></tr>';
const normalRow = '<tr data-inline-row><td>Text</td><td><a id="e" href="/edit" data-edit-link>Edit</a></td></tr>';

beforeEach(() => {
    document.body.innerHTML = '';
});

describe('focus after a row is swapped in', () => {
    test('focuses the input of an edit row', () => {
        document.body.innerHTML = `<table><tbody>${editRow}</tbody></table>`;
        settle(document.querySelector('tr'));
        expect(document.activeElement).toBe(document.getElementById('i'));
    });

    test('focuses the Edit link of a normal row, after a save or Cancel', () => {
        document.body.innerHTML = `<table><tbody>${normalRow}</tbody></table>`;
        settle(document.querySelector('tr'));
        expect(document.activeElement).toBe(document.getElementById('e'));
    });

    test('focuses the input of an edit row that shows an error', () => {
        document.body.innerHTML = '<table><tbody><tr data-inline-row><td><input id="i" data-inline-input aria-invalid="true"><p class="error">Bad</p></td><td><a id="e" data-edit-link href="/x">Edit</a></td></tr></tbody></table>';
        settle(document.querySelector('tr'));
        expect(document.activeElement).toBe(document.getElementById('i'));
    });

    test('does nothing for a swap of something that is not an inline row', () => {
        document.body.innerHTML = `<button id="b">B</button><table><tbody>${normalRow}</tbody></table>`;
        document.getElementById('b').focus();
        settle(document.body);
        settle(document.getElementById('b'));
        expect(document.activeElement).toBe(document.getElementById('b'));
    });

    test('does nothing when the row has nothing to focus', () => {
        document.body.innerHTML = '<button id="b">B</button><table><tbody><tr data-inline-row><td>Text</td></tr></tbody></table>';
        document.getElementById('b').focus();
        settle(document.querySelector('tr'));
        expect(document.activeElement).toBe(document.getElementById('b'));
    });
});
