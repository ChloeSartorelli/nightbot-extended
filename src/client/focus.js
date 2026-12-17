// Moves focus after htmx swaps in a new page, so that screen readers announce the result.
// A new page is a boosted link or form, or a partial swap that fell back to a full page (see src/client/partial-swap.js).
// Focus goes to the flash message, then the error summary, then the <h1>, then <main>.
// A plain-text error has none of these, so focus goes to <body>.
// Focus scrolls the target into view, because htmx does not scroll (scrollIntoViewOnBoost is off in src/portal/pages/layout.jsx).
//
// A tab click on a community page swaps only the region of the page. htmx sends the event on the new region.
// Focus goes to the flash message, then the error summary of the region, then the current tab link.
// The <h2> of the region is visually hidden when the tabs show, so it is not a visible place for focus.
function regionFocusTarget(region) {
    return document.querySelector('main #flash-region > .flash')
        ?? region.querySelector('#form-error')
        ?? region.querySelector('nav.tabs a[aria-current="page"]');
}

function pageFocusTarget() {
    return document.querySelector('main #flash-region > .flash')
        ?? document.querySelector('main #form-error')
        ?? document.querySelector('main h1')
        ?? document.querySelector('main')
        ?? document.body;
}

document.addEventListener('htmx:afterSettle', (event) => {
    const isFullPage = event.detail?.target === document.body;
    if (event.detail?.boosted !== true && !isFullPage) {
        return;
    }
    const isRegion = event.target instanceof Element && event.target.matches('[data-community-region]');
    const target = isRegion ? regionFocusTarget(event.target) : pageFocusTarget();
    if (target === null) {
        return;
    }
    if (!target.hasAttribute('tabindex') && !target.matches('a[href]')) {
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
