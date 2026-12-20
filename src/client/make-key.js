// Makes a random key in the browser, for TOKEN_ENCRYPTION_KEY. The key never goes to the server.
// Markup: a [data-key-maker] element holds a [data-make-key] button that starts hidden, a hidden
// [data-key-result] with a [data-key-input] and a [data-copy-key] button, and a [data-key-status] live region.
// This script shows the button on htmx:load. Clicks use event delegation, so they also work on swapped-in content.
// The key format must match ENCRYPTION_KEY_BYTES in src/crypto.js.
const KEY_BYTES = 32;

// Shows each Make a key button in `root`.
function reveal(root) {
    if (!(root instanceof Element || root instanceof Document)) {
        return;
    }
    for (const button of root.querySelectorAll('[data-make-key]')) {
        button.hidden = false;
    }
}

// Returns a new random key as standard base64.
function makeKey() {
    const bytes = crypto.getRandomValues(new Uint8Array(KEY_BYTES));
    let binary = '';
    for (const byte of bytes) {
        binary += String.fromCharCode(byte);
    }
    return btoa(binary);
}

function makerOf(button) {
    return button.closest('[data-key-maker]');
}

function onMake(button) {
    const maker = makerOf(button);
    const input = maker?.querySelector('[data-key-input]');
    if (!input) {
        return;
    }
    input.value = makeKey();
    maker.querySelector('[data-key-result]').hidden = false;
    maker.querySelector('[data-key-status]').textContent = '';
    input.focus();
    input.select();
}

async function onCopy(button) {
    const maker = makerOf(button);
    const input = maker?.querySelector('[data-key-input]');
    const status = maker?.querySelector('[data-key-status]');
    if (!input || !status) {
        return;
    }
    try {
        await navigator.clipboard.writeText(input.value);
        status.textContent = 'Copied.';
    } catch {
        input.focus();
        input.select();
        status.textContent = 'Copy failed. Select the key and copy it by hand.';
    }
}

document.addEventListener('click', (event) => {
    if (!(event.target instanceof Element)) {
        return;
    }
    const make = event.target.closest('[data-make-key]');
    if (make) {
        onMake(make);
        return;
    }
    const copy = event.target.closest('[data-copy-key]');
    if (copy) {
        onCopy(copy);
    }
});

// htmx:load fires for the first load and for each swapped-in element.
document.addEventListener('htmx:load', (event) => reveal(event.target));
// htmx may send the first htmx:load before this script runs, so also show the buttons already on the page.
reveal(document);
