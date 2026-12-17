import { Hono } from 'hono';
import { html } from 'hono/html';
import { beforeAll, describe, expect, test, vi } from 'vitest';
const { canMock } = vi.hoisted(() => ({ canMock: vi.fn() }));

vi.mock('../../../src/portal/permissions.js', () => ({ can: canMock }));

// test/setup.js already loads the real permissions module, so load the page module again with the mock.
let communityPage;
beforeAll(async () => {
    vi.resetModules();
    ({ communityPage } = await import('../../../src/portal/pages/community-tabs.jsx'));
});

// Renders the Features tab of community "main" when `can()` allows only the given actions.
async function renderTabs(allowed) {
    canMock.mockImplementation((access, action) => allowed.includes(action));
    const app = new Hono();
    app.get('/', (c) => {
        c.set('community', { id: 'main', name: 'Main' });
        c.set('access', { isOwner: false, roles: new Map() });
        return communityPage(c, 'features', html`<p>Content</p>`);
    });
    const response = await app.request('/', {}, {});
    const body = await response.text();
    const nav = /<nav\b[^>]*aria-label="Community sections"[^>]*>([\s\S]*?)<\/nav>/.exec(body)?.[1] ?? '';
    return [...nav.matchAll(/<a\b[^>]*>([^<]*)<\/a>/g)].map((match) => match[1]);
}

describe('the tabs of a community page', () => {
    test('viewPeople alone shows the Features and People tabs', async () => {
        expect(await renderTabs(['viewPeople'])).toEqual(['Features', 'People']);
    });

    test('rotateSecret alone shows the Features and Secret tabs', async () => {
        expect(await renderTabs(['rotateSecret'])).toEqual(['Features', 'Secret']);
    });

    test('no permission shows no tab bar', async () => {
        expect(await renderTabs([])).toEqual([]);
    });
});
