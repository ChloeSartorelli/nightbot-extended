// Puts text in NFC form, collapses runs of whitespace to one space, and trims it.
// The portal and the browser script both use this, so that they compare text the same way.
export function normaliseText(value) {
    return String(value ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();
}
