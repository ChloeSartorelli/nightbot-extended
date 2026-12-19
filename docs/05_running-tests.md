# Running tests

Run `npm test`. This needs Node (see [Prerequisites](00_setup.md#prerequisites)). It runs two Vitest projects: `workerd` for the Worker, and `browser` for the scripts in `src/client/`.

The first time, install the browser that the `browser` project uses. Run `npx playwright install chromium`. On Linux, also run `npx playwright install-deps chromium`, or install the system packages that Chromium needs, if the browser does not start.

The `workerd` project: The tests use [Vitest](https://vitest.dev) with `@cloudflare/vitest-plugin`. They run inside workerd, Cloudflare's local Worker runtime, with a real local D1 database. Nothing is sent to Cloudflare, and you do not need to log in.

- `test/setup.js` applies the migrations from `migrations/` before each test, and empties the database after it. Every test starts with an empty, migrated database.
- Outbound requests (to Twitch and Discord) are caught by [MSW](https://mswjs.io). A test must set up a handler for each request it expects. A request with no handler fails the test, so tests can never reach the real Twitch or Discord. `test/helpers/provider-api.js` has handler builders for the Twitch and Discord APIs, for use with `network.use(...)` from `test/network.js`.
- Run one file with `npx vitest run test/portal/auth/routes.test.js`.

The `browser` project runs `test/client/*.test.js` in headless Chromium. It tests the name chip tooltip, the focus move after htmx swaps, and the confirm dialogs. The tooltip tests load the real chip markup from `src/portal/pages/names.jsx` and the real stylesheet. The `browser` project needs no database and no network.

`TOKEN_ENCRYPTION_KEY` is set for the tests by `TEST_ENCRYPTION_KEY` in `test/helpers/portal.js`. It is a fixed test value, so never use it for real. To run the Worker locally with a key, put `TOKEN_ENCRYPTION_KEY` in a `.dev.vars` file, which git ignores.
