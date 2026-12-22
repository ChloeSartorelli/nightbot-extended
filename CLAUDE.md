# nightbot-api

A Cloudflare Worker with D1. Nightbot calls it for chat commands, and a small portal lets people edit the stored data. Read [README.md](README.md) for how it works, and the pages in [docs/](docs/) for setup and development.

## Commands

- Run the tests with `npm test`. For the Node version, see "Prerequisites" in [docs/00_setup.md](docs/00_setup.md). For how the tests work, see [docs/05_running-tests.md](docs/05_running-tests.md).
- Never run a `wrangler` command that touches Cloudflare (`deploy`, `--remote`, `secret`, `login`) unless asked. The owner deploys.

## Rules

- The rules for code in this repository (plain JavaScript and JSX, migrations, escaping), the feature contract, and the rule for feature tables are in [docs/04_adding-a-feature.md](docs/04_adding-a-feature.md).
- Real deploy values (database ID, hostnames, `OWNER_IDS`) never go in git. They come from build variables or `.env.deploy` through `scripts/write-deploy-config.js`, or from Worker secrets.
- The bot URL contains the community secret. Never log a request URL, path, or query. This includes Hono's `logger()` and any other middleware that logs them. Keep invocation logs off in `wrangler.jsonc`.
- The WAF rule in [docs/00_setup.md](docs/00_setup.md#k-security-rules) (step k) needs the secret length (`SECRET_LENGTH` in `src/crypto.js`). If you change the length, change the rule too.
- Every portal request that is not GET, HEAD, or OPTIONS must pass the Origin check in `src/portal/index.js`. Only POST changes data, except the GET routes listed in [Rules for all code](docs/04_adding-a-feature.md#rules-for-all-code). A GET route that starts a grant for a signed-in user also needs a `Sec-Fetch-Site` check (see the same section).
- `src/portal/permissions.js` decides portal access to communities, people, owners, users, and feature settings. A user's own account and invite accept do not use it. Check permissions before each read or write.
- Prefer a well-maintained library to hand-written code where one fits the job.
- A chat reply must never repeat text that a viewer typed, unless that is an intended function of the feature (for example `!uwu`). A viewer could use it to make the bot say anything. Ask the owner before you add a command that does it.
- Every portal POST shows the user a success or error message (`src/portal/flash.js`). Keep this for new routes. Show errors on the page the user was on, not on a separate error page. See [Portal pages](docs/04_adding-a-feature.md#portal-pages).
- Portal links and forms are sent with htmx. The rules are in [Rules for all code](docs/04_adding-a-feature.md#rules-for-all-code). Keep htmx's history cache off (`historyCacheSize: 0` in `src/portal/pages/layout.jsx`), because some pages show a secret once.
- A feature's setup and usage pages are for signed-in users only, and they open even when the feature is off. Ask the owner before making them public.
- Tests must not reach the network. Mock outbound requests with MSW. Use the Twitch and Discord handlers in `test/helpers/provider-api.js`.

## Writing

- Use NZ English and the Oxford comma in docs and in text that users see.
- Keep code comments short, in simple English (ASD-STE100).
- Keep each fact in one place. Link to the README or the page in `docs/`, and do not copy it.
- In this file, record only what a later session needs, such as rules and constraints. Leave out one-time decisions.
