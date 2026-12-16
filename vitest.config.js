// Two test projects. The "workerd" project runs the Worker tests inside workerd with a real local
// D1 database (see test/setup.js). The "browser" project runs the client script in Chromium.
import { fileURLToPath } from 'node:url';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { playwright } from '@vitest/browser-playwright';
import { defineConfig } from 'vitest/config';

// Vite 8 compiles JSX with Oxc. Oxc does not read jsconfig.json, so set the JSX runtime here.
// Wrangler (esbuild) reads the same setting from jsconfig.json.
const oxc = { jsx: { runtime: 'automatic', importSource: 'hono/jsx' } };

export default defineConfig({
    test: {
        projects: [
            {
                oxc,
                plugins: [
                    cloudflareTest(async () => ({
                        // The tests run with the same compatibility date and D1 binding as the deployed Worker.
                        wrangler: { configPath: './wrangler.jsonc' },
                        miniflare: {
                            // Test-only binding: test/setup.js applies these migrations.
                            bindings: { TEST_MIGRATIONS: await readD1Migrations(fileURLToPath(new URL('./migrations', import.meta.url))) },
                        },
                    })),
                ],
                test: {
                    name: 'workerd',
                    include: ['test/**/*.test.js'],
                    exclude: ['test/client/**'],
                    setupFiles: ['./test/setup.js'],
                    restoreMocks: true,
                },
            },
            {
                oxc,
                // Optimise the JSX runtime up front, so that Vite does not reload the page mid-run.
                optimizeDeps: { include: ['hono/jsx/jsx-dev-runtime'] },
                test: {
                    name: 'browser',
                    include: ['test/client/**/*.test.js'],
                    browser: {
                        enabled: true,
                        headless: true,
                        provider: playwright(),
                        instances: [{ browser: 'chromium' }],
                    },
                },
            },
        ],
    },
});
