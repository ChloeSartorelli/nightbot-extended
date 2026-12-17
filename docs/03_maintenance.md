# Backups, rotating a secret, and removing a community

## Backups

- CLI: `npm run db:export` writes `backup.sql`. It needs the `.env.deploy` file from [setup step d](00_setup.md#d-set-the-deploy-values). Git ignores the backup. The backup also holds the hashes of session tokens and invite tokens, as well as users and quotes. They are hashes only, but treat the file as sensitive and keep it private.
- Dashboard: D1 Time Travel can restore the database to a point in the past. Check the D1 dashboard for your plan's window.

## Rotating a secret

Do this for one community at a time.

1. In the portal, open the community, tick the confirm box, and press "Rotate secret". See [People and roles](01_people-and-roles.md) for who can do this.
2. Copy the new secret and base command. The old secret stops working straight away.
3. Update that community's two base commands in Nightbot ([setup step l](00_setup.md#l-nightbot-commands)).

## Removing a community

1. In the portal, open Communities. Type the community's name next to Delete, and press Delete. This also deletes its quotes, feature settings, roles, and pending invites. Users whose only role was in that community are deleted too. It cannot be undone.
2. Delete its Nightbot base commands.
