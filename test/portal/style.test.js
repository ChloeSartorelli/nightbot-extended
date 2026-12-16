import { expect, test } from 'vitest';
import { get, makePortalEnv } from '../helpers/portal.js';

// Cloudflare serves public/style.css as a static asset, before the Worker runs.
// The pages must link to it, and the CSP must allow it.

test('pages link to the stylesheet that the assets folder serves', async () => {
    const { response, body } = await get(makePortalEnv(), '/');
    expect(body.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(body).toMatch(/<link rel="stylesheet" href="\/style\.css"\/?>/);
    expect(response.headers.get('Content-Security-Policy')).toContain("style-src 'self'");
});

test('pages load the portal script from this site, and the CSP allows scripts from this site only', async () => {
    const { response, body } = await get(makePortalEnv(), '/');
    expect(body).toContain('<script type="module" src="/js/portal.js"></script>');
    const policy = response.headers.get('Content-Security-Policy');
    expect(policy).toContain("script-src 'self';");
    expect(policy).not.toContain('unsafe');
});

test('the Worker does not serve /style.css itself', async () => {
    const { response } = await get(makePortalEnv(), '/style.css');
    expect(response.status).toBe(404);
});
