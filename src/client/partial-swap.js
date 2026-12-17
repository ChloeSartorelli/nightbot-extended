// Some links and forms swap only part of the page: a region or a table row. They set hx-select to the
// element they need. The response can be something else, for example a 404 page, a plain-text error, or
// the home page after the session ended. Swapping that into the region or row would break the page.
// Show it as a full page instead. htmx swaps every response, because of responseHandling in src/portal/pages/layout.jsx.

// The hx-select selector of the request, or null.
function selectorOf(detail) {
    return detail.requestConfig?.elt?.closest('[hx-select]')?.getAttribute('hx-select') ?? null;
}

// True when the response has an element that matches the selector.
function responseFits(response, selector) {
    const template = document.createElement('template');
    template.innerHTML = response;
    return template.content.querySelector(selector) !== null;
}

document.addEventListener('htmx:beforeSwap', (event) => {
    const detail = event.detail;
    if (!detail.shouldSwap || detail.target === document.body) {
        return;
    }
    if (typeof detail.serverResponse !== 'string' || detail.serverResponse.trim() === '') {
        return;
    }
    const selector = selectorOf(detail);
    if (selector === null || responseFits(detail.serverResponse, selector)) {
        return;
    }
    // Swap the page into <body>, like a boosted link.
    detail.target = document.body;
    detail.swapOverride = 'innerHTML';
    detail.selectOverride = 'unset';
    // The link has hx-select-oob, so htmx would move the flash region out of the new page.
    // Remove the attribute, so that htmx keeps the flash region. The old body is replaced, so removing it does no harm.
    detail.requestConfig?.elt?.closest('[hx-select-oob]')?.removeAttribute('hx-select-oob');
});
