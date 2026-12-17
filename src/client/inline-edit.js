// Moves focus after htmx swaps in a row that is edited in place.
// The row has the attribute data-inline-row. htmx sends the event on the new row.
// If the row has an element with data-inline-input, it is an edit row, with or without an error. Focus goes to that element.
// Otherwise focus goes to the element with data-edit-link.
// htmx does not mark these swaps as boosted, so src/client/focus.js does not move focus for them.
document.addEventListener('htmx:afterSettle', (event) => {
    const row = event.target;
    if (!(row instanceof Element) || !row.matches('tr[data-inline-row]')) {
        return;
    }
    const target = row.querySelector('[data-inline-input]') ?? row.querySelector('[data-edit-link]');
    target?.focus();
});
