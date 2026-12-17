# nightbot-api

A small Cloudflare Worker with two jobs. First, Nightbot calls it with `$(urlfetch ...)` to store and fetch quotes in a Cloudflare D1 database. Second, it serves a web portal where people sign in with Twitch or Discord to manage communities and who can edit them. Each community has its own secret and its own quotes. To add more commands, see [Adding a feature](#adding-a-feature).

```
src/index.js                   Worker entry: sends the portal host to the portal, everything else to the bot. Also the cron handler
src/bot.js                     Chat API (a small Hono app): secret lookup, moderator check, reply cap
src/refresh-names.js           Hourly refresh of login display names from Twitch and Discord
src/nightbot.js                Parses the Nightbot-User header
src/params.js                  Parses numbers from chat and form text
src/crypto.js                  SHA-256, random secrets and tokens, base64url
src/features/index.js          Feature registry
src/features/settings.js       Per-community feature settings (on or off), used by chat and the portal
src/features/quotes/           The quotes feature: store.js (SQL and rules), commands.js (chat commands), portal.jsx (portal pages)
src/client/portal.js           Browser entry point: loads htmx and the two scripts below. Built into public/js/portal.js
src/client/focus.js            Moves focus to the result after htmx swaps in a page
src/client/tooltip.js          Shows the tooltip of a name chip
src/portal/index.js            Portal (a Hono app): security headers, method check, CSRF check, sign-in check, routes
src/portal/permissions.js      The permission rules
src/portal/slugs.js            The ID pattern for communities and features, and reserved names
src/portal/http.js             The cookie options and form reading, including repeated fields
src/portal/flash.js            Success and error messages that show once, at the top of a page
src/portal/auth/routes.jsx     Sign in with Twitch or Discord, adding a login, sign out
src/portal/auth/providers.js   Twitch and Discord settings
src/portal/auth/sessions.js    Session cookies and database rows
src/portal/store/              The portal's SQL and rules:
src/portal/store/users.js        Users, logins, first owner from OWNER_IDS, deleting users, what a user can access, and the name refresh queries
src/portal/store/communities.js  Create, rename, rotate, and delete communities
src/portal/store/members.js      Community members and owners
src/portal/store/invites.js      Invite links
src/portal/pages/              One file per set of pages (account, communities, owners, people, users, and more), and the parts they share:
src/portal/pages/layout.jsx      Page layout, error pages, field error helpers, and shared table parts
src/portal/pages/names.jsx       Shows a person's logins as name chips
src/portal/pages/invite-ui.jsx   Invite parts: pending invites table, new link notice, sign-in buttons
src/portal/pages/feature-help.jsx  A feature's Setup and Usage pages, built from its command fields
public/style.css               The portal CSS, served by Cloudflare as a static asset
public/js/                     Built browser scripts (git ignores it, `npm run build:client` makes it)
migrations/                    SQL files, applied in order
test/                          Tests (Vitest: Worker tests in workerd with a local D1 database, and browser tests in Chromium)
jsconfig.json                  JSX settings for Wrangler. `vitest.config.js` sets the same JSX settings for the tests
vitest.config.js               Test setup: a workerd project and a browser project (see Running tests)
wrangler.jsonc                 Worker config: name, hostnames, variables, D1 binding, assets, hourly cron
```

## How it works

Chat commands:

1. Someone types a command in chat, for example `!quote 3`.
2. Nightbot finds the alias and runs the base command, `!botapi`.
3. The base command uses `$(urlfetch)` to call `https://bot.example.com/COMMUNITY_SECRET/run?action=quote&id=3`.
4. Cloudflare's WAF rules block requests with the wrong path, and optionally requests without the Nightbot header (step k).
5. The Worker hashes the secret in the path and finds the community in D1. No match means "Not found".
6. The Worker finds the action (`quote`) in the feature registry. If its feature is not turned on for that community, the reply is "That feature isn't enabled for this community." Otherwise it runs the action and replies in plain text. Nightbot posts the reply in chat.

Nightbot's public command list hides `urlfetch` URLs. It shows `[urlfetch [query]]`. So the secret is only visible to people who can edit commands in your Nightbot dashboard.

Portal:

- One Worker serves two hostnames. Requests to `ADMIN_HOST` (for example `admin.example.com`) go to the portal. Every other hostname goes to the chat API.
- People sign in with Twitch or Discord. The portal stores their provider IDs and display names, never a password.
- Sign-in is by invite only. See [People and roles](#people-and-roles).
- One person is one user, with one or more logins (a Twitch account, a Discord account, or both). A person can add a second login on their account page.
- A cron trigger runs every hour. Each run refreshes the display names of due logins. Discord names are refreshed only if you set the optional bot token.
- A login is due when it was never checked, or was last checked 24 hours or more ago. So a login is checked about once a day, up to the limits in the next point. A login also counts as checked when its name comes from the provider at sign-in, or when the login is added.
- Each run checks up to 800 Twitch logins and 35 Discord logins. That is up to 19,200 Twitch logins and 840 Discord logins a day. These numbers come from the constants at the top of `src/refresh-names.js`.
- Owners create communities and see each community's secret once, when it is created or rotated. Only a hash is stored.
- Features are shared by chat and the portal. For example, quotes can be added with `!addquote` in chat, and also added, edited, searched, and deleted in the portal at Communities -> your community -> Quotes. The portal is open to that community's editors, admins, and owners.
- Features start off in every community. An admin or owner turns each one on or off with the checkboxes on the community page. Turning a feature off keeps its data. Its chat commands and its other portal pages stop working until it is turned on again. Its Setup and Usage pages still open.

## Prerequisites

- A Cloudflare account.
- Node runs the wrangler CLI and the tests. Use Node 22.19 or newer (see `engines` in `package.json`). The tests run in Cloudflare's local runtime (workerd), which `npm ci` installs. They need no Cloudflare account and no login. A second set of tests runs in Chromium, so you also need to install a browser for them once (see [Running tests](#running-tests)).
- A GitHub or GitLab account, if you deploy from the dashboard.
- A Twitch account or a Discord account, to register a login app. One of the two is enough.

The repo includes `package-lock.json`, which pins the exact dependency versions, including wrangler. If you use the CLI, run `npm ci` once to install them. Run all wrangler commands from the repo folder so they use that version.

## Setup

Do these in order. Where there are two options, pick one.

### a. Buy a domain

Dashboard only: Domain Registration -> Register Domains. Search for a name and buy it. The domain is added to your account automatically. You will use two hostnames on it, for example `bot.yourdomain.com` and `admin.yourdomain.com`.

### b. Create the D1 database

- Option A: dashboard. Storage & databases -> D1 SQL database -> Create Database. Name it `nightbot-api`. Copy the database ID.
- Option B: CLI. Run `npx wrangler login`, then `npx wrangler d1 create nightbot-api`. Copy the `database_id` it prints.

### c. Register the login apps

You need one of these. Each gives you a client ID and a client secret.

- Twitch: go to the Twitch developer console (dev.twitch.tv/console) -> Applications -> Register Your Application.
  - OAuth Redirect URL: `https://admin.YOURDOMAIN/callback/twitch`
  - Category: Website Integration
  - Client Type: Confidential
  - After it is created, open Manage, copy the Client ID, and use New Secret to make the client secret.
- Discord: go to discord.com/developers -> Applications -> New Application.
  - Open OAuth2. Add the redirect `https://admin.YOURDOMAIN/callback/discord`.
  - Copy the Client ID. Use Reset Secret to get the Client Secret.

Replace `admin.YOURDOMAIN` with your real admin hostname. Keep the client secrets safe, and do not put them in git.

### d. Edit `wrangler.jsonc`

- Replace `REPLACE_WITH_YOUR_DATABASE_ID` with the database ID.
- In `routes`, replace `bot.example.com` and `admin.example.com` with your real hostnames.
- Set `BOT_HOST` and `ADMIN_HOST` under `vars` to the same hostnames.
- Leave `OWNER_IDS` empty for now.
- Leave `assets` and `triggers` as they are:
  - `assets` serves the static files in `public/`.
  - `triggers.crons` sets when the name refresh runs. Keep it hourly, because each run takes only the logins that are due.

Commit the change and push it to your git host. A dashboard deploy needs this.

### e. Create the tables

Apply every file in `migrations/`, in order. Each file builds on the files before it.

- Option A: dashboard. Open the database -> Console. Paste the contents of each file in `migrations/` in turn, starting with `0001_initial.sql`, and run each one before you paste the next.
- Option B: CLI. Run `npm run db:migrate`. It applies every migration that has not been applied yet.

Pick one route and stay with it. If you use the dashboard console, a later `npm run db:migrate` will try to run `0001` again and fail. When a new migration is added later, apply only the new files.

### f. Deploy

- Option A: dashboard. Workers & Pages -> Create application -> Import a repository. Connect your GitHub or GitLab repo. Set the project name to `nightbot-api`, the same as `name` in `wrangler.jsonc`, or the build fails. Workers Builds runs `npx wrangler deploy` on each push.
- Option B: CLI. Run `npx wrangler login`, then `npm run deploy`.

The deploy builds the browser script `public/js/portal.js` from `src/client/` by itself (`build.command` in `wrangler.jsonc`). You do not run a build step. Dashboard builds install the dev dependencies, so esbuild is there.

Either way, `wrangler.jsonc` is the source of truth for routes, variables, and bindings. Change them in that file. A deploy replaces dashboard changes to them.

### g. Set the secrets

Set the secrets for each login app you registered:

- `TWITCH_CLIENT_ID` and `TWITCH_CLIENT_SECRET`
- `DISCORD_CLIENT_ID` and `DISCORD_CLIENT_SECRET`

A login button shows only when both secrets for that provider are set.

- Option A: dashboard. Worker -> Settings -> Variables and Secrets -> Add. Type: Secret.
- Option B: CLI. Run `npx wrangler secret put TWITCH_CLIENT_ID`, then paste the value. Repeat for each secret.

Optional: `DISCORD_BOT_TOKEN`. The name refresh uses it to look up Discord names. Without it, Discord names are only updated when a person signs in. The Twitch refresh needs no extra secret. It reuses the Twitch client ID and secret above.

1. Go to discord.com/developers -> Applications and open the same application you made in step c.
2. Open Bot. Use Reset Token, and copy the token. It is shown once.
3. The bot does not need to join any server, and it needs no permissions or intents.
4. Set the secret `DISCORD_BOT_TOKEN`, the same way as the others (Option A or B above).

Treat the bot token like a password. Never put it in git or post it in chat.

If Discord names never refresh, look for a `Name refresh stopped` log line with status 401 or 403. It usually means the bot token is wrong or was revoked.

### h. Check the domains

In the dashboard, open the Worker -> Settings -> Domains & Routes. Check that both custom domains are attached, and that `workers.dev` and preview URLs are disabled. `wrangler.jsonc` sets all of this when you deploy.

### i. Make yourself the first owner

Sign-in is by invite only (see [People and roles](#people-and-roles)), so the first owner needs a way in. `OWNER_IDS` is that way. It is only read while nobody is an owner.

1. Find your user ID for the login you want to use:
   - Discord: in Discord, open Settings -> Advanced and turn on Developer Mode. Then right-click your name and choose Copy User ID.
   - Twitch: Twitch has no page for this. Use the Twitch CLI (`twitch api get users -q login=YOURNAME`), or a user ID lookup site that you trust. Use the `id` value, not your login name.
2. In `wrangler.jsonc`, set `OWNER_IDS` to `"twitch:12345"` or `"discord:67890"`. For more than one, separate them with commas: `"twitch:12345,discord:67890"`. This is a variable, not a secret.
3. Commit, push, and deploy again.
4. Open `https://admin.YOURDOMAIN` and sign in with that login. You are now an owner.
5. **After your first sign-in, set `OWNER_IDS` to an empty string in `wrangler.jsonc` and deploy again.** `OWNER_IDS` is ignored once any owner exists, but the portal shows owners a banner until you clear it.

To add more owners, use Owners -> Invite an owner in the portal.

### j. Add a community

Repeat this for each community. A community is a group that shares quotes, for example one streamer's Twitch channel and Discord server.

1. In the portal, open Communities. Under "Create a community", enter an ID (a-z, 0-9, and "-", up to 32 characters) and a display name.
2. The portal shows the secret and the Nightbot base command once. Copy them now. Save the secret in a password manager. Only a hash is stored, so a lost secret cannot be recovered. You can only replace it (see [Backups, rotating a secret, and removing a community](#backups-rotating-a-secret-and-removing-a-community)).
3. Open the community, tick Quotes under Features, then press Save. Until you save the change, `!quote` and the other quote commands reply "That feature isn't enabled for this community."

**Never put a secret in git or post it in chat.**

### k. Security rules

Dashboard only. Open your domain -> Security -> Security rules.

1. Create rule -> Custom rules. Name: "Block wrong path". Use "Edit expression" and enter this (change the hostname):
   ```
   (http.host eq "bot.example.com" and not (len(http.request.uri.path) eq 69 and ends_with(http.request.uri.path, "/run")))
   ```
   Action: Block. Community secrets are 64 characters, so a valid path is `/`, 64 characters, and `/run`: 69 characters. This rule never needs updating when you add communities.
2. Optional: another custom rule, "Block non-Nightbot". Expression (change the hostname):
   ```
   (http.host eq "bot.example.com" and not any(lower(http.request.headers.names[*])[*] == "nightbot-channel"))
   ```
   Action: Block. This only filters noise. Anyone can fake that header.
3. Create rule -> Rate limiting rules (the Free plan allows one). On the Free plan, a rate limiting rule can only use the path and verified bot fields. It cannot match a hostname, so it covers the whole zone. That is fine here, because you only use the two hostnames. Use this expression:
   ```
   (starts_with(http.request.uri.path, "/"))
   ```
   For example, use 30 requests per 10 seconds, and Block for 10 seconds. All chat calls come from Nightbot's servers, so every community shares one per-IP limit. Keep it generous.

Blocked requests do not reach the Worker, so they do not count towards the free request limit. Security Events in the dashboard show the full path of blocked requests, including any secret in it, to anyone with access to your Cloudflare account.

### l. Nightbot commands

Do this in each Nightbot command list. Use the same community secret in every command list that should share quotes (for example a community's Twitch channel and its Discord server). Use a different community for anything that should be kept apart.

Two base commands do the work. Every other command is an alias of one of them:

- `!botapi` (userlevel Everyone) is for commands anyone can use.
- `!botapi-mod` (userlevel Moderator) is for moderator commands.

Both have this response. The portal shows it ready to paste when you create or rotate a secret:

```
$(urlfetch https://bot.example.com/COMMUNITY_SECRET/run?$(query))
```

**Create the two base commands ONLY in the dashboard, never in chat. Chat would post the secret publicly.**

Keep `$(query)` as it is in the base commands. Do not change it to `$(querystring)`. The alias commands on each feature's Setup page already encode the user's text.

After the base commands exist, open the community in the portal. Each feature has a Setup page that lists the exact commands to add, in the Nightbot dashboard and in chat. Each feature also has a Usage page that says what the commands do.

## People and roles

Open a community in the portal, then People.

- Owner: can do everything. Owners create, rename, rotate, and delete communities, invite and remove owners, see and delete users, and edit every community. There is always at least one owner.
- Admin: can edit their community, turn its features on or off, and invite and remove editors in it. Admins cannot touch other admins or owners.
- Editor: can edit their community only.

A person has one role in a community. An admin can do everything an editor can.

To add someone:

1. Create an invite link in the portal. The link is shown once, works once, and expires after 7 days.
2. Send the link to the person.
3. They open it. If they have no account yet, they sign in, and the invite is accepted at once. If they have an account, they sign in and press Accept.

You can revoke a pending invite from the same page. If someone accepts an invite for a lower role than they already have, they keep the higher role.

Invite links stay valid after you remove the person who holds one. Revoke any invite that they still have.

An owner who also has a role in a community shows on the People page with an "Owner" tag. Removing their role does not remove their access, because owners can use every community.

Sign-in is by invite only. The first time, a person needs an invite link. After that, they sign in with the same login. The very first owner is the exception (step i). Someone who signs in with a login that is not linked to a user, and has no valid invite, is refused. No user is made.

The portal shows one chip for each distinct name a person has. The mark on a chip is "T" for a Twitch name and "D" for a Discord name. A chip shows "TD" when the Twitch and Discord names are the same. Hover over, tab to, or tap a chip to see the provider and the provider ID.

### Account page

Everyone who is signed in has an Account page (the link is in the header). It lists their logins. Use it to:

- Add a login. Press "Add Twitch login" or "Add Discord login". You sign in with that provider, and the login is added to your account. If that login already belongs to another user, it is refused.
- Unlink a login. You can only unlink your own, and only when you have more than one.

So a person who has an account through Twitch can add their Discord login, and then sign in with either one. If a person with an account signs in with a new, unlinked login, they are refused. They need to sign in with the old login and add the new one from the Account page.

### Users page (owners only)

Owners have a Users page. It lists every user with their names, owner flag, and community roles. An owner can delete a user, after a confirm step. Deleting a user also deletes their logins, their sessions, and their unused invites (see [Who gets deleted automatically](#who-gets-deleted-automatically)). You cannot delete yourself, or the last owner.

### Who gets deleted automatically

A user is deleted when they have no owner flag and no community role. This happens when:

- an admin or owner removes their last role from a community,
- an owner removes the owner flag of someone who has no community roles, or
- a community is deleted and it was their only role.

Removing an owner keeps any community roles that person has.

Unused invites are deleted in these cases:

- When someone loses a role in a community, the unused invites they made for that community are deleted.
- When someone loses the owner flag, all the unused invites they made are deleted.
- When a user is deleted, the unused invites they made are deleted with them.

## Live test checklist

Nightbot's docs do not confirm some of these points. Check them once after setup.

1. Sign in to the portal with each provider you set up. Check that your display name shows in the header.
2. Check that the Twitch login works from start to finish. Twitch returns the token scope in a non-standard way, and the Worker adjusts for that.
3. Create an invite for an editor, open it in another browser, and sign in with a login that has no account. Check that you land on the home page and the new person sees only that community. Then open the same link again. Check that it says the invite was already used.
4. A regular viewer can run `!quote`. They cannot run `!addquote`, `!editquote`, `!delquote`, or `!botapi-mod`.
5. A viewer who types `!botapi action=delquote&id=1` gets "Only moderators can use that command."
6. Add a quote with special characters, for example `Kia ora, whānau & friends #1 + "test" 🎉`. Run `!quote` for it. It must show the same text in quotation marks, then a dash and the year.
7. Open the Cloudflare logs (dashboard: Worker -> Observability -> Logs, or run `npx wrangler tail`). For each chat request, check these:
   - The logged user is the person who typed the command.
   - `userLevel` is right.
   - Open one log entry's full JSON. No field contains the secret.
   - Do not share `wrangler tail` output. It shows full request URLs, including the secret.
8. Check how cooldowns behave. A cooldown on the alias and a cooldown on the base command may both apply. Test with two people.
9. Make a `urlfetch` fail on purpose. For example, temporarily use a wrong secret in `!botapi`. Check that Nightbot's error reply in chat does not show the URL. Then put the right secret back.
10. If you turned on the "Block non-Nightbot" rule, check that `!quote` still works.
11. In a private browser window, sign in with a login that has no account and no invite. Check that you are refused, with a page that says you need an invite. Check that Users does not list a new user.
12. Open your Account page and add your second login (Twitch or Discord). Sign out, then sign in with the new login. Check that you get the same account. Then try to unlink one login. Check that the last login has no Unlink button.
13. Check that the header shows one chip for each name. Check that the provider and ID show when you hover over a chip, when you tab to it, and when you tap it. Check that Escape hides them, and that a chip in a table still shows them in full.
14. Check that, after you set `OWNER_IDS` to an empty string and deployed again, the "OWNER_IDS is no longer needed" banner is gone.
15. Check the name refresh:
    1. Dashboard: Worker -> Settings -> Trigger Events -> Cron Triggers. Check that the time matches `triggers.crons` in `wrangler.jsonc`.
    2. A login is checked only once every 24 hours, so make your login due first. Run `npx wrangler d1 execute <database name> --remote --command "UPDATE logins SET checked_at = NULL WHERE provider = 'twitch' AND display_name = '<your name>'"`. Or open the database in the Cloudflare dashboard (Storage & databases -> D1 -> your database -> Console) and run the same `UPDATE` statement there. Then change your name on Twitch, and wait for the next hourly run.
    3. Look in Worker -> Observability -> Logs for a line that starts with `{"task":"refresh-names"`. It shows how many names were checked and renamed for each provider. It never shows a token.

    If a name did not change, check again the next day. See [How it works](#how-it-works) for how many logins each run checks.

If the user or `userLevel` check in step 7 fails, the Worker cannot tell moderators apart through aliases. Then put the full `$(urlfetch ...)` URL directly in `!addquote`, `!editquote`, and `!delquote` (no alias) and rely on Nightbot's Moderator userlevel. Create those commands in the dashboard only.

## Adding a feature

A feature is one folder in `src/features/`. It can have chat commands, portal pages, or both. Follow the pattern of `src/features/quotes/`:

- `store.js`: all SQL and rules for the feature. Chat and the portal both call it, so they always agree.
- `commands.js`: the chat commands. They are thin wrappers over `store.js`.
- `portal.jsx`: the portal pages, as Hono routes.
- `index.js`: the feature itself: its `id`, `label`, `commands`, and `portal`.

### Rules for all code

- Write plain JavaScript. Do not use TypeScript.
- Write portal HTML as JSX with `hono/jsx`, in `.jsx` files. Files without JSX keep the `.js` extension.
- Scripts that run in the browser go in `src/client/`. `npm run build:client` bundles them into `public/js/`, which git ignores. The CSP allows scripts from the portal's own host only, so never add an inline script or an event attribute such as `onclick`.
- The portal uses [htmx](https://htmx.org/) to send links and forms.
    - `hx-boost` is on `<body>`, so a page swaps in without a full reload.
    - Pages must still work without JavaScript.
    - Add `hx-boost="false"` to a portal link that redirects to another site. The Twitch and Discord sign-in links are examples. A link whose `href` points to another site needs no attribute, because htmx does not boost it.
    - Use `Form` from `src/portal/pages/layout.jsx` for every form, not a raw `<form>`. It disables the form's submit button while the request runs, so a double click does not send it twice. htmx's `find` selector matches only the first button, so a form must have one submit button. Do not set `hx-disabled-elt` on `<body>`, because htmx logs an error for a link, which has no button.
    - The htmx settings are in the `htmx-config` meta tag in `src/portal/pages/layout.jsx`. They turn off inline styles and `eval`, because the CSP blocks both. They swap in 4xx and 5xx responses, so forms with errors and error pages show. They keep no pages in the history cache, and they leave scrolling to `src/client/focus.js`, which moves focus after a swap.
- Never edit a migration after it has been applied to the live database. Add a new numbered file in `migrations/`.
- JSX escapes values. Never use `dangerouslySetInnerHTML` or `raw()` with user data.

### The feature module

A feature module is the default export of its folder's `index.js`. Its fields:

- `id`: a slug for the portal URL `/c/<community>/<id>`. It must follow these rules:
  - It matches the slug pattern in `src/portal/slugs.js`.
  - It is not in `RESERVED_COMMUNITY_PATHS` in the same file.
  - No other feature has it.
- `label`: the text next to the feature's checkbox on the community page.
- `commands`: optional. An object that maps each command name to a command (fields below). The name is the value of the `action` query parameter of the chat API. It must be lowercase letters, digits, and hyphens. The Setup page shows the chat command as `!` followed by the command's name.
  - `modOnly`: required. A boolean. `true` means only the Nightbot channel owner and moderators can run it. `src/bot.js` does the moderator check, so a command must not do it.
  - `run({ db, community, params, user })`: returns the reply as a string. Its arguments are:
    - `db`: the D1 database.
    - `community`: `{ id, name }`.
    - `params`: the `URLSearchParams` of the query.
    - `user`: the parsed `Nightbot-User` header, or `null`.

    `run` throws `InvalidUsageError` (from `src/features/errors.js`) for missing or badly formed input. Then `src/bot.js` replies with `Usage:` and the command's `usage` line. It also caps the reply length and stops Discord mentions from pinging.
  - The portal builds the feature's Setup and Usage pages from these fields, so each command needs them too:
    - `query`: optional. The part of the Nightbot message after `action=<name>&`, such as `'id=$(querystring)'`. Leave it out when the command takes no input.
    - `usage`: required. The usage line, such as `'!quote [number or text]'`.
    - `description`: required. What the command does, in a short paragraph.
    - `examples`: required. A list of `{ input, reply }` strings. It can be empty.
- `portal`: optional. A function `portal(app)` that adds the portal pages. See below. A feature without `portal` has a checkbox on the community page but no link.

The Worker does not start if two features use the same id or command name. Once a feature is in use, do not rename its commands or the parameters in its `query`, because communities copy them into Nightbot.

The Setup and Usage pages are at `/c/<community>/features/<id>/setup` and `/c/<community>/features/<id>/usage`. Anyone who can open the community can see them, and they open even when the feature is off. They then show a banner under the heading that says the feature is off. The community page links to them.

A new feature starts off in every community. The portal returns a 404 for its pages while it is off, and `src/bot.js` replies that the feature is not enabled. A command must not check whether its feature is on.

### Portal pages

`app` is a [Hono](https://hono.dev) app that the portal mounts at `/c/:community/<id>`, so a route path is relative to that, such as `'/'` or `'/:num/edit'`. Add routes with `app.get` and `app.post`.

Before your routes run, the portal has already checked these things. Do not repeat them.

- The user is signed in.
- The user can edit that community. A community the user cannot open is a 404 and never reaches your routes.
- The feature is turned on for that community.
- A POST comes from the portal's own origin.

In a handler, `c` gives you:

- `c.get('community')` is `{ id, name }`. See [Database tables](#database-tables) for how to use it in queries.
- `c.get('user')` is the signed-in user, with `id` and `displayName`.
- `c.get('access')` is `{ userId, isOwner, roles }`. See `src/portal/permissions.js`.
- `c.env.DB` is the D1 database. `c.env` has the other bindings.

Helpers and errors:

- `page` and `notFoundPage` are in `src/portal/pages/layout.jsx`. So are the field error helpers (`fieldError`, `errorSummary`, `fieldErrorMessage`, `fieldAttributes`) and `Form`.
- `setFlash(c, 'success' | 'error', text)` in `src/portal/flash.js`: call it before a redirect after a successful POST. A POST that renders a page and does not redirect calls `flashNow` instead. Every POST ends with one of these: a success message (`setFlash` or `flashNow`), a field error, or an error flash.
- `redirectWithError(c, href, text)` in `src/portal/flash.js`: redirects (303) to `href` with an error message. Use it when a failed action has no field to fix, for example a button for a person who no longer exists.
- `NotFoundError` and `RedirectError` are in `src/portal/errors.js`. A handler or a helper can throw them. The portal shows the 404 page for `NotFoundError`. For `RedirectError`, it does what `redirectWithError` does with `href` and `message`.
- `readForm` and `readFormValues` (for repeated fields, such as checkboxes) are in `src/portal/http.js`.

A POST with a mistake in a field the user typed:

- returns the same page with the status 400,
- keeps the user's input,
- shows an error summary at the top of the form, and
- shows the message next to each field.

Any other failed POST redirects back with `redirectWithError`.

Return a `Response`, for example `page(...)` or `c.redirect(url, 303)`, or throw one of the errors above. Throw before any write or flash. A throw does not undo them. A wrong method or an unknown path gets the portal's 405 or 404 page by itself.

### Database tables

Every table that holds community data must have a `community_id` column with `REFERENCES communities (id) ON DELETE CASCADE`, so that deleting a community deletes its data. Scope every query by `community.id` and use bound parameters.

### Example

1. Create `src/features/hello/portal.jsx`:

   ```jsx
   import { page } from '../../portal/pages/layout.jsx';

   // The portal mounts these routes at /c/:community/hello.
   export function portal(app) {
       app.get('/', (c) => page(c, 'Hello', <h1>Hello from {c.get('community').name}</h1>));
   }
   ```

2. Create `src/features/hello/index.js`:

   ```js
   import { portal } from './portal.jsx';

   export default {
       id: 'hello',
       label: 'Hello',
       commands: {
           hello: {
               modOnly: false,
               query: 'name=$(querystring)',
               usage: '!hello [name]',
               description: 'Says hello to the name, or to "there" if there is no name.',
               examples: [{ input: '!hello Aroha', reply: 'Hello Aroha!' }],
               async run({ params }) {
                   return `Hello ${params.get('name') ?? 'there'}!`;
               },
           },
       },
       portal,
   };
   ```

3. Add one import and one line to `src/features/index.js`:

   ```js
   import hello from './hello/index.js';

   const FEATURES = [
       quotes,
       hello,
   ];
   ```

4. If the feature needs tables, add a migration such as `migrations/0002_something.sql`. Follow the table rule above. Apply it the same way you created the tables (step e). Dashboard: paste it into the D1 Console. CLI: run `npm run db:migrate`.
5. Copy the tests in `test/features/quotes/`, change them for your feature, and run `npm test`.
6. Deploy.
7. Turn the feature on for each community that uses it, on the community page (see [step j](#j-add-a-community)).
8. In Nightbot, add each chat command, in each command list that uses the feature. The feature's Setup page in the portal lists the exact commands. For the example, the Setup page shows `!hello` as an alias of `!botapi` with the message `action=hello&name=$(querystring)`.

## Backups, rotating a secret, and removing a community

- CLI: `npm run db:export` writes `backup.sql`. It is ignored by git. The backup also holds the hashes of session tokens and invite tokens, as well as users and quotes. They are hashes only, but treat the file as sensitive and keep it private.
- Dashboard: D1 Time Travel can restore the database to a point in the past. Check the D1 dashboard for your plan's window.

Rotating a secret, for one community:

1. In the portal, open Communities and press "Rotate secret" for that community.
2. Copy the new secret and base command. The old secret stops working straight away.
3. Update that community's two base commands in Nightbot (step l).

Removing a community:

1. In the portal, open Communities. Type the community's ID next to Delete, and press Delete. This also deletes its quotes, feature settings, roles, and pending invites. Users whose only role was in that community are deleted too. It cannot be undone.
2. Delete its Nightbot base commands.

## Running tests

Run `npm test`. This needs Node (see Prerequisites). It runs two Vitest projects: `workerd` for the Worker, and `browser` for the scripts in `src/client/`.

The first time, install the browser that the `browser` project uses. Run `npx playwright install chromium`. On Linux, also run `npx playwright install-deps chromium`, or install the system packages that Chromium needs, if the browser does not start.

The `workerd` project: The tests use [Vitest](https://vitest.dev) with `@cloudflare/vitest-plugin`. They run inside workerd, Cloudflare's local Worker runtime, with a real local D1 database. Nothing is sent to Cloudflare, and you do not need to log in.

- `test/setup.js` applies the migrations from `migrations/` before each test, and empties the database after it. Every test starts with an empty, migrated database.
- Outbound requests (to Twitch and Discord) are caught by [MSW](https://mswjs.io). A test must set up a handler for each request it expects. A request with no handler fails the test, so tests can never reach the real Twitch or Discord. `test/helpers/provider-api.js` has handler builders for the Twitch and Discord APIs, for use with `network.use(...)` from `test/network.js`.
- Run one file with `npx vitest run test/portal/auth/routes.test.js`.

The `browser` project runs `test/client/*.test.js` in headless Chromium. It tests the name chip tooltip and the focus move after htmx swaps. The tooltip tests load the real chip markup from `src/portal/pages/names.jsx` and the real stylesheet. The `browser` project needs no database and no network.
