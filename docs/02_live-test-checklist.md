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
18. Check the Clips feature. Turn Clips on, and open the Clips page. Clips uses the channel that you set in step 16.
    1. Press "Connect with Twitch". Check that Twitch shows its approval page for the `clips:edit` permission every time, and that the page then says which account makes the clips.
    2. While the channel is live, run `!clip My title`. Check that the reply is a clip link and does not repeat the title. Check the clip on Twitch:
       - It has the right title.
       - It covers the last seconds before `!clip`.
       - It lasts as long as the length set on the Clips page. The Twitch docs do not confirm this.
       - Note whether Twitch shows it as a featured clip. Note it, but do not pass or fail the step on it.
    3. Turn off "Let viewers set the clip title" on the Clips page. Run `!clip My title` while the channel is live. Check that the clip on Twitch does not have that title, and that the reply is a clip link only. Turn the setting on again.
    4. While the channel is offline, run `!clip`. Check that the reply says the channel is not live.
    5. Check that the clip shows in the list on the Clips page. Check that Edit works for the portal user who has the connected Twitch account as a login, and is greyed out for others. Hover over, tab to, or tap the greyed button to see who can edit.
    6. Press "Remove account". Then check that the app is gone in Twitch -> Settings -> Connections, and that the clip list is empty. Check that the two connect buttons show again.
    7. Connect an account while Clips is on. Then turn Clips off, and open the Clips page from the Manage link. Check that the page is read-only: the connect buttons and the clip settings form are gone. Check that "Remove account" still works.
    8. Look in Worker -> Observability -> Logs, after the clip maintenance run (see `triggers.crons` in `wrangler.jsonc`), for a line that starts with `{"task":"clip-maintenance"`. The line never contains a token. A capacity warning may also appear there. See [If a capacity banner shows](03_maintenance.md#if-a-capacity-banner-shows).

19. Check "Connect and add as my login" on the Clips page. Check the warning text, and that Twitch shows its approval page. Then check that the Twitch account shows on your Account page, and that Edit works on a clip.
20. Open a link to `/c/<community>/clip/connect` from a page on another site (for example, paste it into a page you control). Check that it is refused with an error on the Clips page, and that no account is connected. A request without the `Sec-Fetch-Site` header (an older browser) is refused the same way.
21. If `TOKEN_ENCRYPTION_KEY` is not set yet, open a Clips page as a system owner with Clips on. Check that "Make a key" makes a key, and that "Copy key" copies it. Use that key as the secret.

If the user or `userLevel` check in step 7 fails, the Worker cannot tell moderators apart through aliases. Then create each moderator command without an alias: put the full `$(urlfetch ...)` URL directly in it, and rely on Nightbot's Moderator userlevel. Create those commands in the dashboard only.
