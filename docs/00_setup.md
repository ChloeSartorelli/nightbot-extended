# Setup

## Prerequisites

- A Cloudflare account.
- Node runs the wrangler CLI and the tests. Use Node 22.19 or newer (see `engines` in `package.json`). The tests run in Cloudflare's local runtime (workerd), which `npm ci` installs. They need no Cloudflare account and no login. A second set of tests runs in Chromium, so you also need to install a browser for them once (see [Running tests](05_running-tests.md)).
- A GitHub or GitLab account, if you deploy from the dashboard.
- A Twitch account or a Discord account, to register a login app. One of the two is enough.

The repo includes `package-lock.json`, which pins the exact dependency versions, including wrangler. If you use the CLI, run `npm ci` once to install them. Run all wrangler commands from the repo folder so they use that version.

## Steps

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

A login button shows only when both secrets for that provider are set. Step i adds one more secret, `OWNER_IDS`.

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

### i. Make yourself the first system owner

Sign-in is by invite only (see [People and roles](01_people-and-roles.md)), so the first system owner needs a way in. `OWNER_IDS` is that way. It is a secret. Set it the same way as the others in step g. It is only read while nobody is a system owner.

1. Find your user ID for the login you want to use:
   - Discord: in Discord, open Settings -> Advanced and turn on Developer Mode. Then right-click your name and choose Copy User ID.
   - Twitch: Twitch has no page for this. Use the Twitch CLI (`twitch api get users -q login=YOURNAME`), or a user ID lookup site that you trust. Use the `id` value, not your login name.
2. Set the secret `OWNER_IDS` to `twitch:12345` or `discord:67890` (see step g). For more than one, separate them with commas: `twitch:12345,discord:67890`. A secret takes effect straight away, so you do not need to deploy again.
3. Open `https://admin.YOURDOMAIN` and sign in with that login. You are now a system owner.
4. **After your first sign-in, delete the `OWNER_IDS` secret.** Dashboard: Worker -> Settings -> Variables and Secrets -> delete. CLI: `npx wrangler secret delete OWNER_IDS`. `OWNER_IDS` is ignored once any system owner exists, but the portal shows system owners a banner until you delete it.

To add more system owners, use System owners -> Invite a system owner in the portal.

### j. Add a community

Repeat this for each community. A community is a group that shares quotes, for example one streamer's Twitch channel and Discord server.

1. In the portal, open Communities. Under "Create a community", enter an ID (a-z, 0-9, and "-", up to 32 characters) and a display name.
2. The portal shows the secret and the Nightbot base command once. Copy them now. Save the secret in a password manager. Only a hash is stored, so a lost secret cannot be recovered. You can only replace it (see [Rotating a secret](03_maintenance.md#rotating-a-secret)).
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

When setup is done, work through the [live test checklist](02_live-test-checklist.md).
