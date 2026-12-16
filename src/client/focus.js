// Moves focus after htmx swaps in a new page (a boosted link or form), so that screen readers
// announce the result. Focus goes to the flash message if there is one, then to the error summary,
// then to the <h1>, then to <main>. Focus scrolls the target into view, because htmx does not
// scroll (scrollIntoViewOnBoost is off in src/portal/pages/layout.jsx).
// The flash message has tabindex="-1" from the server (see flashMessage() in src/portal/pages/layout.jsx).
document.addEventListener('htmx:afterSettle', (event) => {
    if (event.detail?.boosted !== true) {
        return;
    }
    const target = document.querySelector('main > .flash')
        ?? document.querySelector('main #form-error')
        ?? document.querySelector('main h1')
        ?? document.querySelector('main');
    if (target === null) {
        return;
    }
    if (!target.hasAttribute('tabindex')) {
        target.setAttribute('tabindex', '-1');
    }
    target.focus();
});

// A request that fails to send or times out leaves the page as it is. htmx disables the button
// while the request runs, and the browser then moves focus to <body>. Give focus back to the
// button (or the form) of the request, so keyboard users do not lose their place.
function restoreFocus(event) {
    if (document.activeElement !== document.body) {
        return;
    }
    const elt = event.detail?.elt;
    if (!elt) {
        return;
    }
    const target = elt.querySelector?.('button') ?? elt;
    if (!target.hasAttribute('tabindex') && !target.matches('button, a[href], input, select, textarea')) {
        target.setAttribute('tabindex', '-1');
    }
    target.focus();
}

document.addEventListener('htmx:sendError', restoreFocus);
document.addEventListener('htmx:timeout', restoreFocus);
