import { beforeEach, describe, expect, test } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { confirmDialog, confirmOpener } from '../../src/portal/pages/confirm-dialog.jsx';
import '../../src/client/confirm-dialog.js';
import '../../src/client/focus.js';
import '../../public/style.css';

function sendLoad() {
    document.querySelector('main').dispatchEvent(new CustomEvent('htmx:load', { bubbles: true }));
}

// Puts the opener and dialog that the server renders into the page.
// Like htmx, it sends htmx:load for the new content, unless `load` is false.
function render({ errors = [], typed = '', load = true } = {}) {
    const opener = confirmOpener({ dialogId: 'd', label: 'Delete', context: 'Night Club', class: 'danger' });
    const dialog = confirmDialog({
        dialogId: 'd',
        inputId: 'confirm-x',
        name: 'Night Club',
        heading: 'Delete community',
        description: 'It cannot be undone.',
        action: '/communities/x/delete',
        submitLabel: 'Delete community',
        errors,
        typed,
    });
    document.body.innerHTML = `<main>${opener}${dialog}</main>`;
    if (load) {
        sendLoad();
    }
}

const dialogElement = () => document.getElementById('d');
const opener = () => page.getByRole('button', { name: 'Delete Night Club' });
const confirmButton = () => page.getByRole('button', { name: 'Delete community' });
const input = () => page.getByLabelText('Type Night Club to confirm');
const wrongName = [{ inputId: 'confirm-x', label: 'Type Night Club to confirm', message: 'Wrong.' }];

beforeEach(() => {
    dialogElement()?.close();
    document.body.innerHTML = '';
});

describe('opening the dialog', () => {
    test('the button opens a modal dialog with Confirm disabled', async () => {
        render();
        expect(dialogElement().open).toBe(false);
        await opener().click();
        expect(dialogElement().open).toBe(true);
        await expect.element(confirmButton()).toBeDisabled();
        await expect.element(input()).toHaveFocus();
    });

    test('htmx:load turns a dialog that the server rendered open into a modal, with its error and text', async () => {
        render({ errors: wrongName, typed: 'Nigh', load: false });
        expect(dialogElement().open).toBe(true);
        expect(dialogElement().matches(':modal')).toBe(false);
        sendLoad();
        expect(dialogElement().matches(':modal')).toBe(true);
        expect(dialogElement().hasAttribute('data-open')).toBe(false);
        // A close event after removing the open attribute would clear the error and the text.
        await new Promise((resolve) => setTimeout(resolve));
        expect(dialogElement().matches(':modal')).toBe(true);
        expect(document.getElementById('form-error')).not.toBe(null);
        await expect.element(input()).toHaveValue('Nigh');
        await expect.element(confirmButton()).toBeDisabled();
    });

    test('htmx:load on the dialog itself also opens it', () => {
        render({ errors: wrongName, load: false });
        dialogElement().dispatchEvent(new CustomEvent('htmx:load', { bubbles: true }));
        expect(dialogElement().matches(':modal')).toBe(true);
    });

    test('focus ends on the error summary inside the dialog after a swap', () => {
        render({ errors: wrongName });
        document.body.dispatchEvent(new CustomEvent('htmx:afterSettle', { bubbles: true, detail: { boosted: true } }));
        expect(document.activeElement).toBe(document.getElementById('form-error'));
        expect(dialogElement().contains(document.activeElement)).toBe(true);
    });
});

describe('the confirm text', () => {
    test('Confirm is disabled until the typed text matches the name', async () => {
        render();
        await opener().click();
        await userEvent.type(input(), 'Night Clu');
        await expect.element(confirmButton()).toBeDisabled();
        await userEvent.type(input(), 'b');
        await expect.element(confirmButton()).toBeEnabled();
    });

    test('extra spaces do not matter, but case does', async () => {
        render();
        await opener().click();
        await userEvent.fill(input(), '  Night    Club ');
        await expect.element(confirmButton()).toBeEnabled();
        await userEvent.fill(input(), 'night club');
        await expect.element(confirmButton()).toBeDisabled();
    });

    test('Confirm is enabled when the typed text already matches on load', async () => {
        render({ errors: wrongName, typed: 'Night Club' });
        await expect.element(confirmButton()).toBeEnabled();
    });
});

describe('closing the dialog', () => {
    test('Cancel closes it, clears the text, and returns focus to the button', async () => {
        render();
        await opener().click();
        await userEvent.fill(input(), 'Night Club');
        await page.getByRole('button', { name: 'Cancel' }).click();
        expect(dialogElement().open).toBe(false);
        expect(dialogElement().querySelector('input').value).toBe('');
        await expect.element(opener()).toHaveFocus();
        await opener().click();
        await expect.element(confirmButton()).toBeDisabled();
    });

    // htmx focuses the [autofocus] input before it sends htmx:load, so the dialog opens with focus inside it.
    function openLikeHtmx() {
        render({ errors: wrongName, typed: 'Nigh', load: false });
        dialogElement().querySelector('input').focus();
        sendLoad();
    }

    test.each([
        ['Cancel', () => page.getByRole('button', { name: 'Cancel' }).click()],
        ['Escape', () => userEvent.keyboard('{Escape}')],
    ])('%s closes a dialog that the server opened, clears its error, and returns focus to the opener', async (_name, close) => {
        openLikeHtmx();
        await close();
        await expect.poll(() => dialogElement().open).toBe(false);
        expect(document.getElementById('form-error')).toBe(null);
        expect(document.getElementById('confirm-x_error')).toBe(null);
        const field = dialogElement().querySelector('input');
        expect(field.hasAttribute('aria-invalid')).toBe(false);
        expect(field.hasAttribute('aria-describedby')).toBe(false);
        await expect.poll(() => document.activeElement).toBe(document.querySelector('[commandfor="d"][command="show-modal"]'));
    });

    test('Confirm is checked again after an htmx request', async () => {
        render();
        await opener().click();
        const submit = dialogElement().querySelector('button[type="submit"]');
        submit.disabled = false;
        document.body.dispatchEvent(new CustomEvent('htmx:afterRequest', { bubbles: true }));
        expect(submit.disabled).toBe(true);
    });

    test('Confirm of a closed dialog is disabled again after an htmx request re-enables it', async () => {
        render();
        await opener().click();
        await userEvent.fill(input(), 'Night Club');
        const submit = dialogElement().querySelector('button[type="submit"]');
        await userEvent.keyboard('{Escape}');
        submit.disabled = false;
        document.body.dispatchEvent(new CustomEvent('htmx:afterRequest', { bubbles: true }));
        expect(submit.disabled).toBe(true);
    });

    test('Escape closes it and clears the text', async () => {
        render();
        await opener().click();
        await userEvent.fill(input(), 'Night');
        await userEvent.keyboard('{Escape}');
        expect(dialogElement().open).toBe(false);
        expect(dialogElement().querySelector('input').value).toBe('');
        await expect.element(opener()).toHaveFocus();
    });
});
