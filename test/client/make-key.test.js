import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';
import '../../src/client/make-key.js';

const maker = `<div data-key-maker>
    <button type="button" data-make-key hidden>Make a key</button>
    <div data-key-result hidden>
        <label>New key <input type="text" readonly data-key-input></label>
        <button type="button" data-copy-key>Copy key</button>
    </div>
    <p role="status" data-key-status></p>
</div>`;

const input = () => document.querySelector('[data-key-input]');
const status = () => document.querySelector('[data-key-status]');
const makeButton = () => page.getByRole('button', { name: 'Make a key' });
const copyButton = () => page.getByRole('button', { name: 'Copy key' });

// Sends the event that htmx sends on swapped-in content.
function load() {
    document.body.dispatchEvent(new CustomEvent('htmx:load', { bubbles: true }));
}

beforeEach(() => {
    document.body.innerHTML = maker;
    load();
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('making a key', () => {
    test('the hidden button is revealed', async () => {
        await expect.element(makeButton()).toBeVisible();
    });

    test('the result area is hidden until a key is made', async () => {
        expect(document.querySelector('[data-key-result]').hidden).toBe(true);
    });

    test('a click fills the input with the base64 of 32 bytes', async () => {
        await makeButton().click();
        const value = input().value;
        expect(value).toMatch(/^[A-Za-z0-9+/]{43}=$/);
        expect(atob(value)).toHaveLength(32);
        expect(document.querySelector('[data-key-result]').hidden).toBe(false);
        expect(document.activeElement).toBe(input());
    });

    test('each click makes a new key', async () => {
        await makeButton().click();
        const first = input().value;
        await makeButton().click();
        expect(input().value).not.toBe(first);
    });
});

describe('copying the key', () => {
    test('copies the key and says so', async () => {
        const writeText = vi.fn().mockResolvedValue(undefined);
        vi.stubGlobal('navigator', { clipboard: { writeText } });
        await makeButton().click();
        await copyButton().click();
        expect(writeText).toHaveBeenCalledWith(input().value);
        await expect.poll(() => status().textContent).toBe('Copied.');
    });

    test('a new key clears the copy message', async () => {
        vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } });
        await makeButton().click();
        await copyButton().click();
        await expect.poll(() => status().textContent).toBe('Copied.');
        await makeButton().click();
        expect(status().textContent).toBe('');
    });

    test('shows the fallback text when copying fails', async () => {
        const writeText = vi.fn().mockRejectedValue(new Error('denied'));
        vi.stubGlobal('navigator', { clipboard: { writeText } });
        await makeButton().click();
        await copyButton().click();
        await expect.poll(() => status().textContent).toContain('copy it by hand');
        expect(document.activeElement).toBe(input());
    });
});
