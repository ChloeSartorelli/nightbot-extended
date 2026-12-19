// True only when Sec-Fetch-Site is "same-origin", so the browser says the request comes from the portal itself.
// A request without the header gives false.
// Browsers do not send Origin on most GET navigations, so the Origin check of the portal cannot cover GET routes.
export function isFromPortal(c) {
    return c.req.header('Sec-Fetch-Site') === 'same-origin';
}
