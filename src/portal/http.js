// Small HTTP helpers for the portal. Hono does the rest: routing, cookies, headers, and HTML.
// Options for every portal cookie. For the "host" prefix, Hono adds Secure and Path=/ and sets no
// Domain. These are the rules of a __Host- cookie, so a subdomain cannot overwrite it.
export const COOKIE_OPTIONS = { prefix: 'host', httpOnly: true, sameSite: 'Lax' };

// Reads the fields of a POST form as a Map of name -> text.
// A field that is not text (a file in a multipart form) is left out.
export async function readForm(c) {
    const fields = new Map();
    for (const [name, value] of Object.entries(await c.req.parseBody())) {
        if (typeof value === 'string') {
            fields.set(name, value);
        }
    }
    return fields;
}

// Reads every value of one repeated field, such as checkboxes with the same name, as an array of text.
export async function readFormValues(c, name) {
    const value = (await c.req.parseBody({ all: true }))[name];
    const values = Array.isArray(value) ? value : [value];
    return values.filter((item) => typeof item === 'string');
}
