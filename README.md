# nightbot-api

A small Cloudflare Worker with two jobs. First, Nightbot calls it with `$(urlfetch ...)` to run feature commands, such as quotes and clips, with data in a Cloudflare D1 database. Second, it serves a web portal where people sign in with Twitch or Discord to manage communities and who can edit them. Each community has its own secret and its own data. To add more commands, see [Adding a feature](docs/04_adding-a-feature.md).

```
src/index.js      Worker entry. Sends portal requests to the portal and all other requests to the bot, and runs the cron jobs.
src/bot.js        Chat API: secret lookup, platform check, moderator check, reply cap
src/features/     One folder per feature (chat commands, portal pages, and SQL), plus the registry
src/portal/       The portal: auth/ (sign-in), store/ (SQL and rules), pages/ (one file per set of pages)
src/client/       Browser scripts, built into public/js/
src/shared/       Code that the Worker and the browser scripts both use
public/           The portal CSS and the built scripts
migrations/       SQL files, applied in order
test/             Vitest tests (see docs/05_running-tests.md)
docs/             Setup, maintenance, and developer guides
```

## How it works

One Worker serves two hostnames. Requests to `ADMIN_HOST` (for example `admin.example.com`) go to the portal. Any other hostname goes to the chat API.

Nightbot commands get set up to route to the chat API, using a secret key to identify which community the command is coming from and get variables to indicate the feature to use, and any other options. The chat API sends a response which nightbot puts into chat.

> [!IMPORTANT]
> Nightbot's public command list hides `urlfetch` URLs. It shows `[urlfetch [query]]`. So chat viewers cannot see the secret. People who can edit commands in your Nightbot dashboard can see it. The portal also shows it once to whoever creates the community or rotates its secret.

There's also a web portal where communities and features can be managed, including things like adding/editing quotes if you don't want to use the nightbot commands for some actions.

### Chat commands

1. Someone types a command in chat, for example `!quote 3`.
2. Nightbot finds the alias and runs the base command, `!botapi`.
3. The base command uses `$(urlfetch)` to call `https://bot.example.com/COMMUNITY_SECRET/run?action=quote&id=3`.
4. Cloudflare's WAF rules block requests with the wrong path, and optionally requests without the Nightbot header ([setup step k](docs/00_setup.md#k-security-rules)).
5. The Worker hashes the secret in the path and finds the community in D1. No match means "Not found".
6. The Worker finds the action (`quote`) in the feature registry. If the command works only on [some platforms](docs/04_adding-a-feature.md#the-feature-module) and was run on another one, the reply is empty. If its feature is not turned on for that community, the reply is "That feature isn't enabled for this community." Otherwise it runs the action and replies in plain text. Nightbot posts the reply in chat.

### Portal

- System owners create communities. A community's secret is shown once, when the community is created or its secret is rotated. Only a hash is stored. For who can rotate a secret, see [People and roles](docs/01_people-and-roles.md).
- A community can have one Twitch channel, and each Twitch channel can belong to one community only. Who can set it is in [People and roles](docs/01_people-and-roles.md).
- Features are shared by chat and the portal. For example, quotes can be managed with chat commands and in the portal at Communities -> your community -> Quotes. The portal is open to that community's editors and admins, and system owners.
- All features are toggled off by default in every community. An admin or system owner turns each one on or off with the checkboxes on the community page. Turning a feature off keeps its data. That feature's chat commands stop working until it is turned on again. While a feature is off, its main page, Setup page, and Usage page still open, and the main page is read-only. Its other pages stop working, except any that the feature lists as available while off (see [Adding a feature](docs/04_adding-a-feature.md#the-feature-module)).
- The Clips feature adds `!clip [name]`. It makes a Twitch clip of the community's Twitch channel and replies with "Clip created:" and the link. The clips come from the site's [clip account](docs/01_people-and-roles.md#clips-account-page-system-owners-only). The portal stores the account's tokens encrypted with the `TOKEN_ENCRYPTION_KEY` secret ([setup step g](docs/00_setup.md#g-set-the-secrets)). For who can do what with clips, see [People and roles](docs/01_people-and-roles.md#clips).
- The UwU feature adds `!uwu <message>`. It replies with the message in uwu speech, and anyone can use it. The reply repeats what the viewer typed. For who can change its settings, see [People and roles](docs/01_people-and-roles.md#uwu).
- People sign in with Twitch or Discord. The portal stores their provider IDs and display names, never a password.
  - Sign-in is by invite only. See [People and roles](docs/01_people-and-roles.md).
  - One person is one user, with one or more logins (a Twitch account, a Discord account, or both). A person can add a second login on their account page.
- Two hourly cron runs do the background work: the name refresh and the clip maintenance. See `triggers.crons` in `wrangler.jsonc`.
- The name refresh updates the names of due logins and of community Twitch channels. Discord names are refreshed only if you set the optional bot token.
  - A login is due when it was never checked, or was last checked 24 hours or more ago. Each login is therefore checked about once a day, within the limits below. A login also counts as checked when its name comes from the provider at sign-in, or when the login is added.
  - Each run checks up to `TWITCH_USER_REQUESTS` x `TWITCH_IDS_PER_REQUEST` Twitch IDs (logins and channels together). These constants are at the top of `src/refresh-names.js`. The comment above them shows that one run stays within `SUBREQUEST_LIMIT` (in `src/limits.js`).
  - Each run checks up to `DISCORD_LOOKUPS_PER_RUN` Discord logins.
  - Each run checks up to `MAX_CHANNELS_PER_RUN` community channels (in `src/limits.js`). It renames the channels whose names changed on Twitch.
- The clip maintenance deletes clip records that are `CLIP_RETENTION_HOURS` hours old or more (in `src/features/clip/store.js`). It also checks the Twitch token of the site's clip account, if one is connected, because Twitch requires an hourly check.
- When the number of community channels nears its limit, the name refresh logs a warning and system owners see a banner. See [If a capacity banner shows](docs/03_maintenance.md#if-a-capacity-banner-shows).

## Docs

- [Setup](docs/00_setup.md): prerequisites, then deploying the Worker and connecting Nightbot.
- [People and roles](docs/01_people-and-roles.md): invites, roles, and who can do what in the portal.
- [Live test checklist](docs/02_live-test-checklist.md): checks to run once after setup.
- [Maintenance](docs/03_maintenance.md): deploying updates, and looking after the database, the secrets, and the limits.
- [Adding a feature](docs/04_adding-a-feature.md): the rules for code in this repository, and how to add chat commands and portal pages.
- [Running tests](docs/05_running-tests.md): how the Worker and browser tests run, and the first-time browser install.
