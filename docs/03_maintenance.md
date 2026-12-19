# Maintenance

## Deploying an update

1. If the update adds files to `migrations/`, apply only the new files, with the migration route you chose in [setup step e](00_setup.md#e-create-the-tables). Do this before you push (Option A) or run the deploy command (Option B). The new code can need the new tables or indexes.
2. Deploy the code, with the option you chose in [setup step f](00_setup.md#f-deploy):
   - Option A: dashboard. Push to your production branch. Workers Builds then deploys it. To deploy again with no code change, push an empty commit (`git commit --allow-empty`).
   - Option B: CLI. Run `npm run deploy`. You can run it again at any time.

## Backups

- CLI: `npm run db:export` writes `backup.sql`. It needs the `.env.deploy` file from [setup step d](00_setup.md#d-set-the-deploy-values). Git ignores the backup. The backup also holds the hashes of session tokens and invite tokens, as well as users and quotes. They are hashes only, but treat the file as sensitive and keep it private.
- Dashboard: D1 Time Travel can restore the database to a point in the past. Check the D1 dashboard for your plan's window.

## Rotating a secret

Do this for one community at a time.

1. In the portal, open the community, then the Secret tab, and press "Rotate secret". In the box that opens, type the community's name and press "Rotate secret" again. See [People and roles](01_people-and-roles.md) for who can do this.
2. Copy the new secret and base command. The old secret stops working straight away.
3. Update that community's two base commands in Nightbot ([setup step l](00_setup.md#l-nightbot-commands)).

## Removing a community

1. In the portal, open Communities. Press Delete next to the community. In the box that opens, type the community's name and press "Delete community". This also deletes its quotes, feature settings, roles, and pending invites. Users whose only role was in that community are deleted too. It cannot be undone.
2. Delete its Nightbot base commands.

## If a capacity banner shows

System owners see a banner when the number of communities with a Twitch channel nears or passes the number that one hourly run can check. The run logs a warning too.

The limit is `MAX_CHANNELS_PER_RUN` in `src/limits.js`. The banner starts at `CHANNELS_WARNING_AT`. Over the limit, every run leaves out the channels with the highest IDs until the count drops. Their names stop updating.

One run's Helix and D1 requests must stay under the Cloudflare subrequest limit (`SUBREQUEST_LIMIT`), which is why there is a cap. The comment at the top of `src/refresh-names.js` shows how they fit. To get under the limit, remove the Twitch channel from communities that no longer need it.
