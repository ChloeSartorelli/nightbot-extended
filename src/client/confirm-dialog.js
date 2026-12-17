// The confirm dialogs of risky actions (see src/portal/pages/confirm-dialog.jsx). The buttons that
// open and close a dialog use invoker commands (commandfor and command), so they need no script.
// This script does three things:
// - It disables Confirm when the page loads, and keeps it disabled until the typed text matches data-confirm-name.
// - It makes a dialog that the server sent back with data-open a modal. Without JavaScript, that
//   dialog is open but not modal.
// - It clears the typed text and the error of a dialog when it closes.
// All handlers are on the document, so that they work for pages that htmx swaps in.
import { normaliseText } from '../shared/normalise-text.js';

function syncConfirm(dialog) {
    const input = dialog.querySelector('input[name="confirm"]');
    const submit = dialog.querySelector('button[type="submit"]');
    submit.disabled = normaliseText(input.value) !== dialog.dataset.confirmName;
}

// `root` is the document or an element that htmx swapped in.
function openMarked(root) {
    const dialogs = root.matches?.('dialog[data-open]') ? [root] : [];
    dialogs.push(...(root.querySelectorAll?.('dialog[data-open]') ?? []));
    for (const dialog of dialogs) {
        dialog.removeAttribute('data-open');
        // The server renders it with the open attribute. Remove it, so that showModal() can run.
        // Do not call close(): its close event would clear the text and the error.
        dialog.removeAttribute('open');
        syncConfirm(dialog);
        dialog.showModal();
    }
}

// Removes the error that the server rendered, so that a reopened dialog shows no error for text that is gone.
function clearError(dialog) {
    dialog.querySelector('#form-error')?.remove();
    const input = dialog.querySelector('input[name="confirm"]');
    dialog.querySelector(`#${CSS.escape(input.id)}_error`)?.remove();
    input.removeAttribute('aria-invalid');
    input.removeAttribute('aria-describedby');
}

document.addEventListener('input', (event) => {
    const dialog = event.target.closest?.('dialog[data-confirm-dialog]');
    if (dialog) {
        syncConfirm(dialog);
    }
});

// The close event does not bubble, so listen in the capture phase.
document.addEventListener('close', (event) => {
    const dialog = event.target;
    if (!dialog.matches?.('dialog[data-confirm-dialog]')) {
        return;
    }
    dialog.querySelector('input[name="confirm"]').value = '';
    syncConfirm(dialog);
    clearError(dialog);
    // A dialog that the server opened has no opener that the browser can return focus to. When htmx
    // swaps it in, it focuses the input first, so the browser returns focus to that input.
    const active = document.activeElement;
    if (!active || active === document.body || !active.isConnected || dialog.contains(active)) {
        document.querySelector(`[commandfor="${CSS.escape(dialog.id)}"][command="show-modal"]`)?.focus();
    }
}, true);

// htmx re-enables the button of a form after a request, even if the text does not match.
document.addEventListener('htmx:afterRequest', () => {
    for (const dialog of document.querySelectorAll('dialog[data-confirm-dialog]')) {
        syncConfirm(dialog);
    }
});

// htmx sends htmx:load for the new content after each swap, before htmx:afterSettle. So the dialog is
// open before src/client/focus.js moves focus to the error summary inside it.
function init(root) {
    for (const dialog of root.querySelectorAll?.('dialog[data-confirm-dialog]') ?? []) {
        syncConfirm(dialog);
    }
    openMarked(root);
}

document.addEventListener('htmx:load', (event) => init(event.target));
init(document);
