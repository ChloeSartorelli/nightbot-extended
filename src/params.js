// Parse a positive whole number, with one optional leading "#" (as in "#3").
// Returns the number, or null if the string is not one.
export function parsePositiveInt(value) {
    const digits = value.replace(/^#/, '');
    if (!/^[0-9]{1,9}$/.test(digits)) {
        return null;
    }
    const number = Number(digits);
    return number > 0 ? number : null;
}

// Parse a user ID from a form field. Returns the number, or null if the text is not one.
export function parseUserId(value) {
    return /^[0-9]{1,15}$/.test(value ?? '') ? Number(value) : null;
}

// Parse a whole number written as digits only, up to three of them. Returns the number, or null.
export function parseWholeNumber(value) {
    const text = String(value ?? '').trim();
    return /^[0-9]{1,3}$/.test(text) ? Number(text) : null;
}
