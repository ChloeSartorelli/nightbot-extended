# Adding a feature

A feature is one folder in `src/features/`. It can have chat commands, portal pages, or both. Follow the pattern of `src/features/quotes/`:

- `store.js`: all SQL and rules for the feature. Chat and the portal both call it, so they always agree.
- `commands.js`: the chat commands. They are thin wrappers over `store.js`.
- `portal.jsx`: the portal pages, as Hono routes.
- `index.js`: the feature itself: its `id`, `label`, `commands`, and `portal`.

## Rules for all code

- Write plain JavaScript. Do not use TypeScript.
- Write portal HTML as JSX with `hono/jsx`, in `.jsx` files. Files without JSX keep the `.js` extension.
- Scripts that run in the browser go in `src/client/`. Code that both the Worker and a browser script use goes in `src/shared/`, and must not import anything from the Worker. `npm run build:client` bundles them into `public/js/`, which git ignores. The CSP allows scripts from the portal's own host only, so never add an inline script or an event attribute such as `onclick`.
- The portal uses [htmx](https://htmx.org/) to send links and forms.
    - `hx-boost` is on `<body>`, so a page swaps in without a full reload.
    - Pages must still work without JavaScript.
    - Add `hx-boost="false"` to a portal link that redirects to another site. The Twitch and Discord sign-in links are examples. A link whose `href` points to another site needs no attribute, because htmx does not boost it.
    - Use `Form` from `src/portal/pages/layout.jsx` for every form, not a raw `<form>`. It disables the form's submit button while the request runs, so a double click does not send it twice. htmx's `find` selector matches only the first button, so a form must have one submit button. Do not set `hx-disabled-elt` on `<body>`, because htmx logs an error for a link, which has no button.
    - A link or form that swaps only part of a page must set `hx-select` to the element it expects. If the response does not have that element, the page loads as a full page. See `src/client/partial-swap.js`.
    - The htmx settings are in the `htmx-config` meta tag in `src/portal/pages/layout.jsx`. They turn off inline styles and `eval`, because the CSP blocks both. They swap in 4xx and 5xx responses, so forms with errors and error pages show. They keep no pages in the history cache, and they leave scrolling to `src/client/focus.js`, which moves focus after a swap.
- Some GET routes start an OAuth grant for a signed-in user (the account link and the clip connect). Each one has two more rules:
    - The provider must show its approval page again. Set `linkParameters` for the provider in `src/portal/auth/providers.js` (for example, Twitch's `force_verify`). Then another site cannot finish the grant without the person.
    - The route must refuse a request that does not come from the portal. Use `isFromPortal()` in `src/portal/auth/fetch-site.js`, and show the error with `redirectWithError`. Sign-in and invite routes do not use this check, because a person can open them from another site, for example from an invite link.
- Only POST changes data, with three exceptions. The OAuth GET routes rely on the state cookie and PKCE. `/clip-connect/:token` relies on a one-time token, which a system owner makes with a POST. That route has no session, so it skips the `isFromPortal()` check. It still sets `linkParameters`. The callback takes the user from the database row that is bound to the OAuth state, never from the cookie. The third is the UwU page: opening it adds the community's default `uwu_settings` row if it is missing (see [Database tables](#database-tables)).
- Never edit a migration after it has been applied to the live database. Add a new numbered file in `migrations/`.
- A migration is applied before the code that needs it is deployed (see [Deploying an update](03_maintenance.md#deploying-an-update)). So the code that is live must still work after the migration runs. Add tables, columns, and indexes in a migration that is applied before the deploy. Put a drop or rename of a table or column in its own migration file. Apply that file after the deploy (see step 4 of [Deploying an update](03_maintenance.md#deploying-an-update)).
- Do not put SQL comments in a migration. The D1 dashboard console does not run a pasted file that has them. Explain the schema in [Database tables](#database-tables) instead.
- Do not put a line break inside a quoted value in a migration. The D1 dashboard console can change the line break to a space. Write `|` in place of each line break, and wrap the value in `replace(..., '|', char(10))`, as `migrations/0008_uwu_line_breaks.sql` does.
- JSX escapes values. Never use `dangerouslySetInnerHTML` or `raw()` with user data.
- In Worker code, log a caught error with `logFailure()` in `src/log.js`. Never log the error object or its stack. See the comment on `logFailure()` for the reason.

## The feature module

A feature module is the default export of its folder's `index.js`. Its fields:

- `id`: a slug for the portal URL `/c/<community>/<id>`. It must follow these rules:
  - It matches the slug pattern in `src/portal/slugs.js`.
  - It is not in `RESERVED_COMMUNITY_PATHS` in the same file.
  - No other feature has it.
- `label`: the name of the feature in the Features table on the community page.
- `commands`: optional. An object that maps each command name to a command (fields below). The name is the value of the `action` query parameter of the chat API. It must be lowercase letters, digits, and hyphens. The Setup page shows the chat command as `!` followed by the command's name.
  - `modOnly`: required. A boolean. `true` means only the Nightbot channel owner and moderators can run it. `src/bot.js` does the moderator check, so a command must not do it.
  - `platforms`: optional. A list of provider ids. The valid ids are the keys of `PROVIDER_NAMES` in `src/nightbot.js`. Leave it out to let the command work on every platform. The Usage page lists the platforms.
    - `src/bot.js` reads the provider in the `Nightbot-Channel` header. If the request also has a `Nightbot-User` header, the provider in that header must be in the list too. A timer has no `Nightbot-User` header, so the channel alone decides.
    - `src/bot.js` checks `platforms` before the feature-off check. If the `Nightbot-Channel` header is missing, or a header's provider is missing or not in the list, `src/bot.js` sends an empty reply and does not run the command. A command must not check the platform itself.
    - Anyone with the community secret can set these headers. Use `platforms` to keep a command out of chat on other platforms, not as a security check.
  - `run({ db, env, community, params, user })`: returns the reply as a string. Its arguments are:
    - `db`: the D1 database.
    - `env`: the Worker bindings and secrets, for a command that calls another service.
    - `community`: `{ id, name }`.
    - `params`: the `URLSearchParams` of the query.
    - `user`: the parsed `Nightbot-User` header, or `null`.

    `run` throws `InvalidUsageError` (from `src/features/errors.js`) for missing or badly formed input. Then `src/bot.js` replies with `Usage:` and the command's `usage` line. It also caps the reply length and stops Discord mentions from pinging.
  - The portal builds the feature's Setup and Usage pages from these fields, so each command needs them too:
    - `query`: optional. The part of the Nightbot message after `action=<name>&`, such as `'id=$(querystring)'`. Leave it out when the command takes no input.
    - `usage`: required. The usage line, such as `'!quote [number or text]'`.
    - `description`: required. What the command does, in a short paragraph.
    - `examples`: required. A list of `{ input, reply }` strings. It can be empty.
- `portal`: optional. A function `portal(app)` that adds the portal pages. See below. A feature without `portal` gets Setup and Usage buttons in the Features table, but no Manage button. A feature with `portal` always gets a Manage link, even when the feature is off.
- `availableWhenOff`: optional. A list of extra routes that still work while the feature is off. Each is a string `'METHOD /path'`, with the path relative to the feature's app, such as `'POST /remove'`. HEAD counts as GET. Do not list `'GET /'`, because the main page always opens while the feature is off.

The Worker does not start if two features use the same id or command name. It also does not start if a command's `platforms` is not a non-empty list of provider ids without repeats. Once a feature is in use, do not rename its commands or the parameters in its `query`, because communities copy them into Nightbot.

The Setup and Usage pages are at `/c/<community>/features/<id>/setup` and `/c/<community>/features/<id>/usage`. Anyone who can open the community can see them, and they open even when the feature is off. They then show a banner under the heading that says the feature is off. The community page links to them. A feature with portal pages must also show `breadcrumbs` and `featureHelpLinks` on its main page. See [Portal pages](#portal-pages).

A new feature starts off in every community. While it is off, the portal opens only the feature's main page (`GET /`) and the routes in `availableWhenOff`. Every other route is a 404. `src/bot.js` replies that the feature is not enabled. A command must not check whether its feature is on.

The main page must be read-only while the feature is off: no forms or controls that change data, except forms that post to a route in `availableWhenOff`. It must check `c.get('featureIsOn')`, and while the feature is off, show `featureOffBanner` (see the helpers below).

## Portal pages

`app` is a [Hono](https://hono.dev) app that the portal mounts at `/c/:community/<id>`, so a route path is relative to that, such as `'/'` or `'/:num/edit'`. Add routes with `app.get` and `app.post`.

Before your routes run, the portal has already checked these things. Do not repeat them.

- The user is signed in.
- The user can edit that community. A community the user cannot open is a 404 and never reaches your routes.
- The feature is turned on for that community, unless the route is the main page (`GET /`) or is in `availableWhenOff`. Those routes also run while it is off.
- A POST comes from the portal's own origin.

In a handler, `c` gives you:

- `c.get('community')` is `{ id, name }`. See [Database tables](#database-tables) for how to use it in queries.
- `c.get('user')` is the signed-in user, with `id` and `displayName`.
- `c.get('access')` is `{ userId, isOwner, roles }`. See `src/portal/permissions.js`.
- `c.get('feature')` is your feature's definition.
- `c.get('featureIsOn')` is `true` when the feature is on for the community. It is `false` on the main page and on `availableWhenOff` routes while the feature is off.
- `c.env.DB` is the D1 database. `c.env` has the other bindings.

Helpers and errors:

- `featureHelpLinks(communityId, feature)` in `src/portal/pages/feature-help.jsx`: returns the links "Set up in Nightbot" and "Usage in chat", for the feature's main page (the `'/'` route). Put them under the heading.
- `featureOffBanner(c, feature, note)` in `src/portal/pages/feature-help.jsx`: returns the banner that says the feature is off. Show it only while `c.get('featureIsOn')` is false, directly under the heading. `note` is optional text that says what the page still lets people do. Pass it only when that is true for the person who sees the page.
- `breadcrumbs(items)` in `src/portal/pages/layout.jsx`: the trail above the heading. `items` is a list of `{ text, href }`, and the last item is the current page, so it has no link. The main page of a feature shows the community (with a link to its page), then the feature. See the example below.
- `page` and `notFoundPage` are in `src/portal/pages/layout.jsx`. So are the field error helpers (`fieldError`, `errorSummary`, `fieldErrorMessage`, `fieldAttributes`) and `Form`.
- `setFlash(c, 'success' | 'error', text)` in `src/portal/flash.js`: call it before a redirect after a successful POST. A POST that renders a page and does not redirect calls `flashNow` instead. A POST that htmx sends and that returns part of a page, such as a table row, adds `flashOutOfBand(type, text)` (from `layout.jsx`) to the response. It puts the message in the flash region of the page. Every POST ends with one of these: a success message (`setFlash`, `flashNow`, or `flashOutOfBand`), a field error, or an error flash.
- Inline editing of a table row: the row has `data-inline-row`, its input has `data-inline-input`, and its Edit link has `data-edit-link`. `src/client/inline-edit.js` uses these to move focus after a swap. The Edit link, the Save form, and the Cancel button also set `hx-select="[data-inline-row]"` (see [Rules for all code](#rules-for-all-code)). The quotes feature is an example.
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

## Database tables

Every table that holds community data must have a `community_id` column with `REFERENCES communities (id) ON DELETE CASCADE`, so that deleting a community deletes its data. Scope every query by `community.id` and use bound parameters.

Community names are unique. The comparison ignores the case of A-Z only (SQLite `NOCASE`).

All timestamps are UTC text from `datetime('now')`, for example `2026-12-01 09:30:00`.

`communities.twitch_channel_id` is unique, so a Twitch channel belongs to at most one community. A feature reads the channel with `getTwitchChannel()` in `src/portal/store/communities.js`.

The `clip_account` table holds the Twitch account of the Clips feature. The table has at most one row, with `id` 1. The row exists only while an account is connected. `token_broken` is `1` when the account must be connected again.

`clip_settings.forbidden` is `1` when Twitch refused a clip for the community's channel. It is a community column, because each community has its own channel.

The `clip_connect_links` table holds the one-time links that connect the Clips account from a window with no session. It keeps the SHA-256 hash of the token only. A link lasts `CONNECT_LINK_LIFETIME_MINUTES` minutes (in `src/features/clip/store.js`). Opening the link sets `state_hash`, the hash of the OAuth state, and moves the expiry to `CONNECT_LINK_OPEN_MINUTES` minutes from then. The callback finds the row by that hash, and removes it when it uses it. The table has at most one row. The row is also removed when an account is connected.

The `uwu_settings` table has one row per community. The defaults live only in the column `DEFAULT`s, so no code repeats them. `getUwuSettings()` adds the row on the first read, and a reset deletes it. `faces`, `actions`, `replacements`, and `keep_words` hold one item per line. A `replacements` line is `word=replacement`. A later change to a default needs a migration that rebuilds the table. Copy the rows into the new table, or the migration deletes all saved settings. Copied rows keep their old values.

The `clips` table holds the clips that `!clip` made. Clip maintenance deletes rows after `CLIP_RETENTION_HOURS` hours (in `src/features/clip/store.js`). `edit_url` is the link to edit the clip on Twitch. The edit link lasts up to 24 hours, so the clip list keeps a clip no longer than that.

`communities.twitch_channel_id` and `twitch_channel_name` are both set or both `NULL`.

Secrets and tokens are stored as SHA-256 hashes only: `communities.secret_hash`, `sessions.token_hash`, `invites.token_hash`, and `clip_connect_links.token_hash`.

The one exception is the Twitch tokens of the Clips feature. The Worker must use them, so `clip_account.token_ciphertext` holds them encrypted with AES-GCM. The key is the `TOKEN_ENCRYPTION_KEY` secret. See `encryptText()` in `src/crypto.js`.

`community_features.feature_id` has no foreign key, because feature IDs live in code. A missing row means the feature is off.

## Features that hook into core code

Most features stay in their own folder. A hook is core code that depends on a feature. Ask whether a new feature really needs one, because each hook makes core code know about the feature. Clips is an example. To find its hooks, search for `clip` (any case) outside the feature folder, for example with `grep -ril clip src --exclude-dir=clip`. One example is the content security policy in `src/portal/index.js`.

## Example

1. Create `src/features/hello/portal.jsx`:

   ```jsx
   import { breadcrumbs, page } from '../../portal/pages/layout.jsx';
   import { featureHelpLinks, featureOffBanner } from '../../portal/pages/feature-help.jsx';

   // The portal mounts these routes at /c/:community/hello.
   export function portal(app) {
       app.get('/', (c) => {
           const community = c.get('community');
           const feature = c.get('feature');
           return page(c, 'Hello', (
               <>
                   {breadcrumbs([{ text: community.name, href: `/c/${community.id}` }, { text: 'Hello' }])}
                   <h1>Hello from {community.name}</h1>
                   {c.get('featureIsOn') ? null : featureOffBanner(c, feature)}
                   <p>{featureHelpLinks(community.id, feature)}</p>
               </>
           ));
       });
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

4. If the feature needs tables, add a migration such as `migrations/0002_something.sql`. Follow the table rule above. Apply it the same way you created the tables ([setup step e](00_setup.md#e-create-the-tables)). Dashboard: paste it into the D1 Console. CLI: run `npm run db:migrate`.
5. Copy the tests in `test/features/quotes/`, change them for your feature, and run `npm test`.
6. Deploy.
7. Turn the feature on for each community that uses it, on the community page (see [setup step j](00_setup.md#j-add-a-community)).
8. In Nightbot, add each chat command, in each command list that uses the feature. The feature's Setup page in the portal lists the exact commands. For the example, the Setup page shows `!hello` as an alias of `!botapi` with the message `action=hello&name=$(querystring)`.
