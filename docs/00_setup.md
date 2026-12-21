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
- Option B: CLI. Run `npx wrangler login`, then `npx wrangler d1 create nightbot-api --update-config=false`. Copy the `database_id` it prints. The flag stops wrangler offering to write the real ID into `wrangler.jsonc`.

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

### d. Set the deploy values

`wrangler.jsonc` holds placeholders only. Your real values stay out of git. `scripts/write-deploy-config.js` writes them into `wrangler.deploy.jsonc` (ignored by git) each time you deploy.

Collect these three values:

- `D1_DATABASE_ID`: the database ID from step b.
- `BOT_HOST` and `ADMIN_HOST`: your two hostnames, for example `bot.yourdomain.com` and `admin.yourdomain.com`. Use lower case, with no `https://`, port, or path. They must be different.

For a dashboard deploy, you add them in [step f](#f-deploy). For a CLI deploy, create a file named `.env.deploy` in the repo root. Git ignores it. Do not name it `.env`, because `wrangler dev` reads that file as local Worker variables. Put these three lines in it:

```
D1_DATABASE_ID=00000000-0000-0000-0000-000000000000
BOT_HOST=bot.yourdomain.com
ADMIN_HOST=admin.yourdomain.com
```

The script stops with an error that names the variable if a value is missing or wrong.

Leave `assets` and `triggers` in `wrangler.jsonc` as they are:

- `assets` serves the static files in `public/`.
- `triggers.crons` holds two hourly runs: the name refresh and the clip maintenance. See [How it works](../README.md#portal) for what each run does. For capacity warnings, see [If a capacity banner shows](03_maintenance.md#if-a-capacity-banner-shows).

### e. Create the tables

Apply every file in `migrations/`, in order. Each file builds on the files before it.

- Option A: dashboard. Open the database -> Console. Paste the contents of each file in `migrations/` in turn, starting with `0001_initial.sql`, and run each one before you paste the next.
- Option B: CLI. Run `npm run db:migrate`. It needs the `.env.deploy` file from [step d](#d-set-the-deploy-values). It applies every migration that has not been applied yet.

Pick one route and stay with it. If you use the dashboard console, a later `npm run db:migrate` will try to run `0001` again and fail. When a new migration is added later, apply only the new files.

### f. Deploy

- Option A: dashboard.
  1. Workers & Pages -> Create application -> Import a repository. Connect your GitHub or GitLab repo. Set the project name to `nightbot-api`, the same as `name` in `wrangler.jsonc`, or the build fails.
  2. On the import screen, set the deploy command to `npm run deploy`. Workers Builds runs it on each push.
  3. Add the three values from [step d](#d-set-the-deploy-values) as build variables. Add them on the import screen if it offers them, or at Worker -> Settings -> Build -> Build variables and secrets. Without them, the first build fails safely with "D1_DATABASE_ID is not set". Add them and retry the build.
  4. Turn off preview builds: Settings -> Build -> Branch control -> clear "Enable Preview Builds". Non-production builds use the placeholders in `wrangler.jsonc`, so they fail.
- Option B: CLI. Run `npx wrangler login`, then `npm run deploy`. It needs the `.env.deploy` file from [step d](#d-set-the-deploy-values).

The deploy builds the browser script `public/js/portal.js` from `src/client/` by itself (`build.command` in `wrangler.jsonc`). You do not run a build step. Dashboard builds install the dev dependencies, so esbuild is there.

Either way, a deploy replaces dashboard changes to the routes, variables, and bindings. Change the hostnames and the database ID in the deploy values from step d. Change everything else in `wrangler.jsonc`. The secrets (step g) and `OWNER_IDS` (step i) are not in that file.

### g. Set the secrets

Set the secrets for each login app you registered:

- `TWITCH_CLIENT_ID` and `TWITCH_CLIENT_SECRET`
- `DISCORD_CLIENT_ID` and `DISCORD_CLIENT_SECRET`

A login button shows only when both secrets for that provider are set. Step i adds one more secret, `OWNER_IDS`.

- Option A: dashboard. Worker -> Settings -> Variables and Secrets -> Add. Type: Secret.
- Option B: CLI. Run `npx wrangler secret put TWITCH_CLIENT_ID`, then paste the value. Repeat for each secret.

The Clips feature is optional. It needs the Twitch login app (step c) as well as `TOKEN_ENCRYPTION_KEY`, so a Discord-only setup cannot use Clips. `TOKEN_ENCRYPTION_KEY` encrypts the tokens of the [clip account](01_people-and-roles.md#clips-account-page-system-owners-only). Make it with `openssl rand -base64 32`, and set it the same way as the others. Once the portal runs, a system owner can also use the ["Make a key" button](01_people-and-roles.md#clips-account-page-system-owners-only). Keep a copy somewhere safe, apart from your database backups. For what happens if you change it, see [Changing TOKEN_ENCRYPTION_KEY](03_maintenance.md#changing-token_encryption_key).

Optional: `DISCORD_BOT_TOKEN`. The name refresh uses it to look up Discord names. Without it, Discord names are only updated when a person signs in. The Twitch refresh needs no extra secret. It reuses the Twitch client ID and secret above.

1. Go to discord.com/developers -> Applications and open the same application you made in step c.
2. Open Bot. Use Reset Token, and copy the token. It is shown once.
3. The bot does not need to join any server, and it needs no permissions or intents.
4. Set the secret `DISCORD_BOT_TOKEN`, the same way as the others (Option A or B above).

Treat the bot token like a password. Never put it in git or post it in chat.

If Discord names never refresh, look for a `Name refresh stopped` log line with status 401 or 403. It usually means the bot token is wrong or was revoked.

### h. Check the domains

In the dashboard, open the Worker -> Settings -> Domains & Routes. Check that both custom domains are attached, and that `workers.dev` and preview URLs are disabled. The deploy sets all of this.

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

1. In the portal, open Communities. Under "Create a community", enter a name. The portal makes the community's ID from it, for example "My Channel" becomes `my-channel`. The ID is part of the community's page addresses and does not change when you rename the community.
2. The portal shows the secret and the Nightbot base command once. Copy them now. Save the secret in a password manager. Only a hash is stored, so a lost secret cannot be recovered. You can only replace it (see [Rotating a secret](03_maintenance.md#rotating-a-secret)).
3. Open the community, tick Quotes under Features, then press Save. Until you save the change, `!quote` and the other quote commands reply "That feature isn't enabled for this community."

**Never put a secret in git or post it in chat.**

### k. Security rules

Dashboard only. Open your domain -> Security -> Security rules.

1. Create rule -> Custom rules. Name: "Block wrong path". Use "Edit expression" and enter this (change the hostname):
   ```
   (http.host eq "bot.example.com" and not (len(http.request.uri.path) eq 69 and ends_with(http.request.uri.path, "/run")))
   ```
   What it does: it blocks every request to the bot hostname whose path does not have the shape of a bot URL. Scanners and guessed paths stop at Cloudflare. It checks only the length and the ending, not whether the secret is real. The Worker checks that.

   Action: Block. Community secrets are 64 characters, so a valid path is `/`, 64 characters, and `/run`: 69 characters. This rule never needs updating when you add communities.
2. Optional: another custom rule, "Block non-Nightbot". Expression (change the hostname):
   ```
   (http.host eq "bot.example.com" and not any(lower(http.request.headers.names[*])[*] == "nightbot-channel"))
   ```
   What it does: it blocks requests to the bot hostname that have no `Nightbot-Channel` header. Nightbot sends that header with every `$(urlfetch)`, so browsers and most bots are blocked.

   Action: Block. This only filters noise. Anyone can fake that header.
3. Create rule -> Rate limiting rules (the Free plan allows one). On the Free plan, a rate limiting rule can only use the path and verified bot fields. It cannot match a hostname, so it covers the whole zone. That is fine here, because you only use the two hostnames. Use this expression:
   ```
   (starts_with(http.request.uri.path, "/"))
   ```
   What it does: it blocks an IP address for a short time after it sends too many requests. Requests to both hostnames count together. This slows down anyone who tries many secrets or floods the portal.

   For example, use 30 requests per 10 seconds, and Block for 10 seconds. All chat calls come from Nightbot's servers, so every community shares one per-IP limit. Keep it generous.

Blocked requests do not reach the Worker, so they do not count towards the free request limit. Security Events in the dashboard show the full path of blocked requests, including any secret in it, to anyone with access to your Cloudflare account.

### l. Nightbot commands

A Nightbot account has one command list. The account's Twitch channel and any Discord server linked to the account [share that list](https://docs.nightbot.tv/discord). The channel and the server always use the same community secret.

Some commands work only on some platforms. On another platform, Nightbot posts nothing. A command's Usage page says where it works.

Two base commands do the work. Every other command is an alias of one of them:

- `!botapi` (userlevel Everyone) is for commands anyone can use.
- `!botapi-mod` (userlevel Moderator) is for moderator commands.

Both have this response. The portal shows it ready to paste when you create or rotate a secret:

```
$(urlfetch https://bot.example.com/COMMUNITY_SECRET/run?$(query))
```

**Create the two base commands ONLY in the dashboard, never in chat. Chat would post the secret publicly.**

Keep `$(query)` as it is in the base commands. Do not change it to `$(querystring)`. The alias commands on each feature's Setup page already encode the user's text.

After the base commands exist, open the community in the portal. Each feature has a Setup page that lists the exact commands to add, in the Nightbot dashboard and in chat. Each feature also has a Usage page that says what the commands do. Both pages are in the Pages column of the Features tab, linked as "Setup" and "Usage".

When setup is done, work through the [live test checklist](02_live-test-checklist.md).
