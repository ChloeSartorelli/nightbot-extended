// Errors that a portal handler can throw. The portal's onError (see index.js) turns each one
// into a response and does not log it.

// The page does not exist. The portal shows the 404 page.
export class NotFoundError extends Error {
    constructor() {
        super('Not found.');
        this.name = 'NotFoundError';
    }
}

// The portal redirects (303) to `href` and shows `message` as an error.
export class RedirectError extends Error {
    constructor(href, message) {
        super(message);
        this.name = 'RedirectError';
        this.href = href;
    }
}
