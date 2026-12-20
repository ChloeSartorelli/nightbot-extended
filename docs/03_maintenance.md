# Maintenance

## Deploying an update

1. If the update adds files to `migrations/`, apply only the new files, with the migration route you chose in [setup step e](00_setup.md#e-create-the-tables). Do this before you push (Option A) or run the deploy command (Option B). The new code can need the new tables or indexes. Leave a migration that drops or renames a table or column for step 4.
2. If the update needs a new secret, set it first ([setup step g](00_setup.md#g-set-the-secrets)). Check [setup](00_setup.md) for other new steps before you deploy.
3. Deploy the code, with the option you chose in [setup step f](00_setup.md#f-deploy):
   - Option A: dashboard. Push to your production branch. Workers Builds then deploys it. To deploy again with no code change, push an empty commit (`git commit --allow-empty`).
   - Option B: CLI. Run `npm run deploy`. You can run it again at any time.
4. Apply any migration that drops or renames a table or column. Use the migration route you chose in [setup step e](00_setup.md#e-create-the-tables). Do this after the deploy. Before the deploy, the live code still uses what the migration removes.

## Backups

- CLI: `npm run db:export` writes `backup.sql`. It needs the `.env.deploy` file from [setup step d](00_setup.md#d-set-the-deploy-values). Git ignores the backup. The backup also holds the hashes of session tokens and invite tokens, as well as users and quotes. They are hashes only, but treat the file as sensitive and keep it private. It also holds the encrypted Twitch tokens of the Clips feature. Keep backups apart from the `TOKEN_ENCRYPTION_KEY` secret, because the two together reveal the tokens.
- Dashboard: D1 Time Travel can restore the database to a point in the past. Check the D1 dashboard for your plan's window.

## Rotating a secret

Do this for one community at a time.

1. In the portal, open the community, then the Secret tab, and press "Rotate secret". In the box that opens, type the community's name and press "Rotate secret" again. See [People and roles](01_people-and-roles.md) for who can do this.
2. Copy the new secret and base command. The old secret stops working straight away.
3. Update that community's two base commands in Nightbot ([setup step l](00_setup.md#l-nightbot-commands)).

## Removing a community

1. In the portal, open Communities. Press Delete next to the community. In the box that opens, type the community's name and press "Delete community". This deletes all of its data, such as quotes and clips, its roles, and its pending invites. Users whose only role was in that community are deleted too. It cannot be undone. See the table rule in [Database tables](04_adding-a-feature.md#database-tables).
2. Delete its Nightbot base commands.

## Changing TOKEN_ENCRYPTION_KEY

The old key cannot read the stored Twitch tokens. After you set a new key, a system owner must remove the Twitch account on the Clips account page, then connect it again.

## Changing the Twitch app or its client secret

Changing the Twitch app (its client ID) or its client secret can stop the stored clip tokens from refreshing. If that happens, a system owner removes the Twitch account on the Clips account page and connects it again.

## If a capacity banner shows

System owners see a banner when the number of communities with a Twitch channel nears or passes the number that one hourly run can check. The run logs a warning too.

- Twitch channels: the limit is `MAX_CHANNELS_PER_RUN` in `src/limits.js`. The banner starts at `CHANNELS_WARNING_AT`. Over the limit, every run leaves out the channels with the highest IDs until the count drops. Their names stop updating.

One run's requests to Twitch and D1 must stay under the Cloudflare subrequest limit (`SUBREQUEST_LIMIT`). The cap keeps the name refresh under it. The comments in `src/limits.js` and `src/refresh-names.js` show how it adds up. The clip run checks one account, so it needs no cap. To get under the limit, remove the Twitch channel from communities that no longer need it.
