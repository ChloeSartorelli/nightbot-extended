# Live test checklist

This page lists what only a live setup can confirm: Nightbot, Twitch, Cloudflare, and real browsers. Check these once after setup.

1. Sign in to the portal with each provider you set up. Check that your display name shows in the header.
2. Check that the Twitch login works from start to finish. Twitch returns the token scope in a non-standard way, and the Worker adjusts for that.
3. Create an invite for an editor, open it in another browser, and sign in with a login that has no account. Check that you land on the home page and the new person sees only that community. Then open the same link again. Check that it says the invite was already used.
4. A regular viewer can run `!quote`. They cannot run moderator commands, such as `!delquote` or `!botapi-mod`. Each feature's Setup page lists its moderator commands.
5. A viewer who types `!botapi action=delquote&id=1` gets "Only moderators can use that command."
6. Add a quote with special characters, for example `Kia ora, whānau & friends #1 + "test" 🎉`. Run `!quote` for it. It must show the same text in quotation marks, then a dash and the year.
7. Open the Cloudflare logs (dashboard: Worker -> Observability -> Logs, or run `npx wrangler tail`). For each chat request, check these:
   - The logged user is the person who typed the command.
   - `userLevel` is right.
   - Open one log entry's full JSON. No field contains the secret.
   - Do not share `wrangler tail` output. It shows full request URLs, including the secret.
8. Check how cooldowns behave. A cooldown on the alias and a cooldown on the base command may both apply. Test with two people.
9. Make a `urlfetch` fail on purpose. For example, temporarily use a wrong secret in `!botapi`. Check that Nightbot's error reply in chat does not show the URL. Then put the right secret back.
10. If you turned on the "Block non-Nightbot" rule ([setup step k](00_setup.md#k-security-rules)), check that `!quote` still works.
11. In a private browser window, sign in with a login that has no account and no invite. Check that you are refused, with a page that says you need an invite. Check that Users does not list a new user.
12. Open `/account/link/twitch` from a page on another site. Check that it is refused with a message on the Account page. Then add your second login (Twitch or Discord) with the button on the Account page. Sign out, then sign in with the new login. Check that you get the same account. Then try to unlink one login. Check that the last login has no Unlink button.
13. Check that the header shows one chip for each name. Check that the provider and ID show when you hover over a chip, when you tab to it, and when you tap it. Check that Escape hides them, and that a chip in a table still shows them in full.
14. Check that, after you deleted the `OWNER_IDS` secret ([setup step i](00_setup.md#i-make-yourself-the-first-system-owner)), the "OWNER_IDS is no longer needed" banner is gone.
15. Check the name refresh:
    1. Dashboard: Worker -> Settings -> Trigger Events -> Cron Triggers. Check that the time matches `triggers.crons` in `wrangler.jsonc`.
    2. A login is checked only once every 24 hours, so make your login due first. Run `npx wrangler d1 execute <database name> --remote --config wrangler.deploy.jsonc --command "UPDATE logins SET checked_at = NULL WHERE provider = 'twitch' AND display_name = '<your name>'"`. That file exists after any of `npm run deploy`, `npm run db:migrate`, or `npm run db:export` has run. Or open the database in the Cloudflare dashboard (Storage & databases -> D1 -> your database -> Console) and run the same `UPDATE` statement there. Then change your name on Twitch, and wait for the next hourly run.
    3. Look in Worker -> Observability -> Logs for a line that starts with `{"task":"refresh-names"`. It shows how many names were checked and renamed for each provider. The line never contains a token. A capacity warning may also appear there. See [If a capacity banner shows](03_maintenance.md#if-a-capacity-banner-shows).

    If a name did not change, check again the next day. See [How it works](../README.md#how-it-works) for how many logins each run checks.

16. Check the Twitch channel tab. As a system owner, set a channel and check that the page shows its name. As an admin, check that the tab is not there. Try the same channel in a second community, and check that the portal refuses it.
17. Check the channel name refresh. Change the display name of the channel on Twitch, and wait for the next hourly run. Check that the Twitch channel tab shows the new name. See step 15 for the schedule and the logs.

If the user or `userLevel` check in step 7 fails, the Worker cannot tell moderators apart through aliases. Then create each moderator command without an alias: put the full `$(urlfetch ...)` URL directly in it, and rely on Nightbot's Moderator userlevel. Create those commands in the dashboard only.
