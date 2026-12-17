# nightbot-api

A small Cloudflare Worker with two jobs. First, Nightbot calls it with `$(urlfetch ...)` to store and fetch quotes in a Cloudflare D1 database. Second, it serves a web portal where people sign in with Twitch or Discord to manage communities and who can edit them. Each community has its own secret and its own quotes. To add more commands, see [Adding a feature](docs/adding-a-feature.md).

```
src/index.js      Worker entry. Sends portal requests to the portal and all other requests to the bot, and runs the cron job.
src/bot.js        Chat API: secret lookup, moderator check, reply cap
src/features/     One folder per feature (chat commands, portal pages, and SQL), plus the registry
src/portal/       The portal: auth/ (sign-in), store/ (SQL and rules), pages/ (one file per set of pages)
src/client/       Browser scripts, built into public/js/
public/           The portal CSS and the built scripts
migrations/       SQL files, applied in order
test/             Vitest tests (see docs/running-tests.md)
docs/             Setup, maintenance, and developer guides
```

## How it works

Chat commands:

1. Someone types a command in chat, for example `!quote 3`.
2. Nightbot finds the alias and runs the base command, `!botapi`.
3. The base command uses `$(urlfetch)` to call `https://bot.example.com/COMMUNITY_SECRET/run?action=quote&id=3`.
4. Cloudflare's WAF rules block requests with the wrong path, and optionally requests without the Nightbot header ([setup step k](docs/setup.md#k-security-rules)).
5. The Worker hashes the secret in the path and finds the community in D1. No match means "Not found".
6. The Worker finds the action (`quote`) in the feature registry. If its feature is not turned on for that community, the reply is "That feature isn't enabled for this community." Otherwise it runs the action and replies in plain text. Nightbot posts the reply in chat.

Nightbot's public command list hides `urlfetch` URLs. It shows `[urlfetch [query]]`. So the secret is only visible to people who can edit commands in your Nightbot dashboard.

Portal:

- One Worker serves two hostnames. Requests to `ADMIN_HOST` (for example `admin.example.com`) go to the portal. Every other hostname goes to the chat API.
- People sign in with Twitch or Discord. The portal stores their provider IDs and display names, never a password.
- Sign-in is by invite only. See [People and roles](docs/people-and-roles.md).
- One person is one user, with one or more logins (a Twitch account, a Discord account, or both). A person can add a second login on their account page.
- A cron trigger runs every hour. Each run refreshes the display names of due logins. Discord names are refreshed only if you set the optional bot token.
- A login is due when it was never checked, or was last checked 24 hours or more ago. So a login is checked about once a day, up to the limits in the next point. A login also counts as checked when its name comes from the provider at sign-in, or when the login is added.
- Each run checks up to 800 Twitch logins and 35 Discord logins. That is up to 19,200 Twitch logins and 840 Discord logins a day. These numbers come from the constants at the top of `src/refresh-names.js`.
- Owners create communities and see each community's secret once, when it is created or rotated. Only a hash is stored.
- Features are shared by chat and the portal. For example, quotes can be managed with chat commands and in the portal at Communities -> your community -> Quotes. The portal is open to that community's editors, admins, and owners.
- Features start off in every community. An admin or owner turns each one on or off with the checkboxes on the community page. Turning a feature off keeps its data. Its chat commands and its other portal pages stop working until it is turned on again. Its Setup and Usage pages still open.

## Docs

- [Setup](docs/setup.md): prerequisites, then deploying the Worker and connecting Nightbot.
- [People and roles](docs/people-and-roles.md): invites, roles, and who can do what in the portal.
- [Live test checklist](docs/live-test-checklist.md): checks to run once after setup.
- [Backups, rotating a secret, and removing a community](docs/maintenance.md): looking after the database and the community secrets.
- [Adding a feature](docs/adding-a-feature.md): the rules for code in this repository, and how to add chat commands and portal pages.
- [Running tests](docs/running-tests.md): how the Worker and browser tests run, and the first-time browser install.
