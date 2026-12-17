import htmx from 'htmx.org';
import { beforeEach, describe, expect, test } from 'vitest';
import '../../src/client/focus.js';
import '../../src/client/partial-swap.js';

const PAGE = '<!DOCTYPE html><html><head><title>Error</title></head><body><main><div id="flash-region"></div><h1>Not found</h1></main></body></html>';

// Sends the event that htmx sends before it swaps, and returns the detail that the handler can change.
function beforeSwap(elt, target, serverResponse, extra = {}) {
    const detail = { requestConfig: { elt }, target, serverResponse, shouldSwap: true, swapOverride: undefined, selectOverride: undefined, ...extra };
    elt.dispatchEvent(new CustomEvent('htmx:beforeSwap', { bubbles: true, detail }));
    return detail;
}

function expectFullPage(detail) {
    expect(detail.target).toBe(document.body);
    expect(detail.swapOverride).toBe('innerHTML');
    expect(detail.selectOverride).toBe('unset');
}

function expectUnchanged(detail, target) {
    expect(detail.target).toBe(target);
    expect(detail.swapOverride).toBeUndefined();
    expect(detail.selectOverride).toBeUndefined();
}

// The fixture has the tab link, with hx-select-oob on the link like the portal, and a row with an Edit link.
const FIXTURE = `
    <div id="flash-region">Old</div>
    <a id="tab" href="/p" hx-get="/p" hx-select="#region" hx-select-oob="#flash-region:innerHTML" hx-target="#region" hx-swap="outerHTML">Tab</a>
    <div id="region">Old region</div>
    <table><tbody><tr id="row" data-inline-row><td>
        <a id="edit" href="/e" hx-get="/e" hx-target="closest tr" hx-select="[data-inline-row]" hx-swap="outerHTML">Edit</a>
        <form id="save" hx-post="/s" hx-target="closest tr" hx-select="[data-inline-row]" hx-swap="outerHTML"><button id="submit" type="submit">Save</button></form>
    </td></tr></tbody></table>`;

beforeEach(() => {
    document.body.innerHTML = FIXTURE;
    document.body.removeAttribute('tabindex');
});

describe('a swap with hx-select', () => {
    test('leaves a response that has the selected element', () => {
        const tab = document.getElementById('tab');
        const region = document.getElementById('region');
        expectUnchanged(beforeSwap(tab, region, '<main><div id="region">New</div></main>'), region);
        expect(tab.hasAttribute('hx-select-oob')).toBe(true);
    });

    test('leaves a row that has the selected attribute, with a template after it', () => {
        const edit = document.getElementById('edit');
        const row = document.getElementById('row');
        expectUnchanged(beforeSwap(edit, row, '<tr data-inline-row><td>New</td></tr><template><div>x</div></template>'), row);
    });

    test.each([
        ['a page', PAGE],
        ['a plain-text error', 'Forbidden'],
        ['a row without the attribute', '<tr><td>New</td></tr>'],
    ])('shows %s without the selected element as a full page', (name, response) => {
        const edit = document.getElementById('edit');
        expectFullPage(beforeSwap(edit, document.getElementById('row'), response));
    });

    test('removes hx-select-oob from the link, so that htmx keeps the flash region of the new page', () => {
        const tab = document.getElementById('tab');
        beforeSwap(tab, document.getElementById('region'), PAGE);
        expect(tab.hasAttribute('hx-select-oob')).toBe(false);
    });
});

describe('a swap that needs no change', () => {
    test('leaves a request without hx-select', () => {
        document.body.innerHTML = '<a id="plain" href="/x">X</a><div id="t"></div>';
        const target = document.getElementById('t');
        expectUnchanged(beforeSwap(document.getElementById('plain'), target, PAGE), target);
    });

    test('leaves a swap whose target is the body', () => {
        const tab = document.getElementById('tab');
        expectUnchanged(beforeSwap(tab, document.body, PAGE), document.body);
    });

    test('leaves a response that htmx does not swap', () => {
        const edit = document.getElementById('edit');
        const row = document.getElementById('row');
        expectUnchanged(beforeSwap(edit, row, PAGE, { shouldSwap: false }), row);
    });

    test('leaves an empty response', () => {
        const tab = document.getElementById('tab');
        const region = document.getElementById('region');
        expectUnchanged(beforeSwap(tab, region, ''), region);
    });
});

describe('with htmx', () => {
    // Answers every htmx request with the given body, without a network request.
    function stubRequests(status, body) {
        const Real = window.XMLHttpRequest;
        window.XMLHttpRequest = class {
            constructor() {
                this.upload = { addEventListener() {} };
                this.status = status;
                this.response = body;
                this.responseText = body;
                this.responseURL = 'http://localhost/final';
            }
            open() {}
            setRequestHeader() {}
            getResponseHeader() { return null; }
            getAllResponseHeaders() { return ''; }
            overrideMimeType() {}
            abort() {}
            send() {
                setTimeout(() => this.onload?.(), 0);
            }
            addEventListener(name, fn) { this[`on${name}`] = fn; }
        };
        return () => { window.XMLHttpRequest = Real; };
    }

    async function settled() {
        await new Promise((resolve) => setTimeout(resolve, 100));
    }

    const TAB_PAGE = '<!DOCTYPE html><html><head><title>T</title></head><body><main><div id="flash-region"><div class="flash">Fresh</div></div><div id="region">New region</div></main></body></html>';

    async function act(id, status, body) {
        htmx.config.responseHandling = [{ code: '[23]..', swap: true }, { code: '[45]..', swap: true, error: true }];
        htmx.process(document.body);
        const restore = stubRequests(status, body);
        try {
            document.getElementById(id).click();
            await settled();
        } finally {
            restore();
        }
    }

    test('a matching response swaps the region and the flash region', async () => {
        await act('tab', 200, TAB_PAGE);
        expect(document.getElementById('region').textContent).toBe('New region');
        expect(document.getElementById('flash-region').textContent).toBe('Fresh');
    });

    test('a page in place of a region replaces the body, keeps the flash region, and moves focus to the heading', async () => {
        await act('tab', 404, PAGE);
        expect(document.querySelector('h1')?.textContent).toBe('Not found');
        expect(document.querySelectorAll('#flash-region')).toHaveLength(1);
        expect(document.getElementById('region')).toBeNull();
        expect(document.activeElement).toBe(document.querySelector('h1'));
    });

    test('a page in place of a row replaces the body and moves focus to the heading', async () => {
        await act('edit', 404, PAGE);
        expect(document.querySelector('table')).toBeNull();
        expect(document.activeElement).toBe(document.querySelector('h1'));
    });

    test('a plain-text 403 in place of a row replaces the body and moves focus to it', async () => {
        await act('submit', 403, 'Forbidden');
        expect(document.body.textContent.trim()).toBe('Forbidden');
        expect(document.querySelector('table')).toBeNull();
        expect(document.activeElement).toBe(document.body);
        expect(document.body.getAttribute('tabindex')).toBe('-1');
    });

    test('a row from a Save swaps the row, and the flash template still reaches the flash region', async () => {
        await act('submit', 200, '<tr id="new" data-inline-row><td>New</td></tr><template><div hx-swap-oob="innerHTML:#flash-region"><div class="flash success">Quote saved.</div></div></template>');
        expect(document.getElementById('new')).not.toBeNull();
        expect(document.getElementById('row')).toBeNull();
        expect(document.getElementById('flash-region').textContent).toBe('Quote saved.');
        expect(document.getElementById('region')).not.toBeNull();
    });
});
