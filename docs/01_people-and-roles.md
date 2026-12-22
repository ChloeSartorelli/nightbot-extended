# People and roles

Open a community in the portal, then open its People tab.

- System owner: can do everything. System owners create, rename, and delete communities, invite and remove system owners, see and delete users, set a community's Twitch channel (in the Twitch channel tab), manage the [Clips account](#clips-account-page-system-owners-only), and edit every community. There is always at least one system owner.
- Admin: can edit their community, turn its features on or off, rotate its secret (in the Secret tab), and invite and remove editors in it. Admins cannot touch other admins or system owners.
- Editor: can edit their community only.

A person has one role in a community. An admin can do everything an editor can.

To add someone:

1. Create an invite link in the portal. The link is shown once, works once, and expires after 7 days.
2. Send the link to the person.
3. They open it. If they have no account yet, they sign in, and the invite is accepted at once. If they have an account, they sign in and press Accept.

You can revoke a pending invite from the same page. If someone accepts an invite for a lower role than they already have, they keep the higher role.

Invite links stay valid after you remove the person who holds one. Revoke any invite that they still have.

Whoever creates a community or rotates its secret sees the secret once. After you remove a system owner or an admin, rotate the secrets they could have seen.

A system owner who also has a role in a community shows on the People tab with a "System owner" tag. Removing their role does not remove their access, because system owners can use every community.

Sign-in is by invite only. The first time, a person needs an invite link. After that, they sign in with the same login. The very first system owner is the exception ([setup step i](00_setup.md#i-make-yourself-the-first-system-owner)). Someone who signs in with a login that is not linked to a user, and has no valid invite, is refused. No user is made.

The portal shows one chip for each distinct name a person has. The mark on a chip is "T" for a Twitch name and "D" for a Discord name. A chip shows "TD" when the Twitch and Discord names are the same. Hover over, tab to, or tap a chip to see the provider and the provider ID.

## Clips

- The Twitch account that makes the clips is set on the [Clips account page](#clips-account-page-system-owners-only). Admins and system owners can set a community's clip length and whether viewers can set the clip title. Editors can view the Clips page.
- With "Let viewers set the clip title" on (the default), any viewer who can use `!clip` chooses the title, and Twitch shows the clip under the bot account. Turn the setting off, or limit the user level of `!clip` in Nightbot, to prevent this.
- Everyone who can open the Clips page sees an "Edit on Twitch" link for each clip that has one. The link opens the clip's edit page on Twitch. Twitch checks who is signed in. Only the channel owner, its Twitch editors, and the account that made the clip can change the clip.
- The Clips page opens read-only while the Clips feature is off. The "Edit on Twitch" links and the note above the table still show, because the editing happens on Twitch.

Changing or clearing the community's Twitch channel deletes its saved clips. It clears a "Twitch refused" banner too, because that banner is about the old channel. The bot account stays connected.

The Clips page can show two banners:

- "Connect again": the stored token of the bot account no longer works. This banner shows in every community. A system owner can fix it. Everyone else is told to ask a system owner.
- "Twitch refused": Twitch refused the last clip of this community's channel. The channel may have turned clips off or limited who can clip. Or the bot account may be banned or timed out in the channel.

## UwU

Anyone who can edit the community, editors included, can change or reset the UwU settings. The UwU page is read-only while the UwU feature is off.

## Clips account page (system owners only)

One Twitch account makes the clips for every community. System owners have a "Clips account" link in the header. The page opens whether or not any community has Clips on. It shows the connected account, or says that none is connected. To use it:

- Press "Connect with Twitch" to connect the bot account. Use a dedicated bot account.
  - Twitch connects the account that is signed in on twitch.tv. To use another account, sign out of twitch.tv first.
  - Twitch always shows its approval page.
  - The portal refuses a connect request that does not come from the portal itself.
  - Connecting does not add the account as a login of your portal account.
- Press "Make a connect link" to connect the bot account from a private window, without signing out of twitch.tv in your main window.
  - The page shows the link once. Open it in a private window or another browser where the bot account is signed in on twitch.tv.
  - The link works once, and only while no account is connected. Open it within 5 minutes of making it. After you open it, you have 10 minutes to finish at Twitch. A new link replaces the old one, even if someone is using the old one at Twitch.
  - Do not paste the link into a chat app, because a link preview can use it up. Anyone who opens the link first can connect their own Twitch account as the bot.
- Press "Remove account" to remove it. That deletes the saved clips of every community and asks Twitch to revoke the account's tokens. Twitch does not document that this ends every grant. To be sure, the person who connected the account can also disconnect the app in Twitch -> Settings -> Connections. To use another account, remove the current one, then connect the new one.
- While `TOKEN_ENCRYPTION_KEY` is not set, the page shows a "Make a key" button. The browser makes the key. The portal does not send or keep it. For how to set it, see [setup step g](00_setup.md#g-set-the-secrets).

If the account must be connected again, a banner says so. Remove the account, then connect it again.

## Account page

Everyone who is signed in has an Account page (the link is in the header). It lists their logins. Use it to:

- Add a login. Press "Add Twitch login" or "Add Discord login". You sign in with that provider, and the login is added to your account. If that login already belongs to another user, it is refused. You must use the buttons on the Account page. A link from another site, an email, or a bookmark is refused.
- Unlink a login. You can only unlink your own, and only when you have more than one.

So a person who has an account through Twitch can add their Discord login, and then sign in with either one. If a person with an account signs in with a new, unlinked login, they are refused. They need to sign in with the old login and add the new one from the Account page.

## Users page (system owners only)

System owners have a Users page. It lists every user with their names, whether they are a system owner, and their community roles. A system owner can delete a user, after a confirm step. Deleting a user also deletes their logins, their sessions, and their unused invites (see [Who gets deleted automatically](#who-gets-deleted-automatically)). You cannot delete yourself, or the last system owner.

## Who gets deleted automatically

A user is deleted when they are not a system owner and have no community role. This happens when:

- an admin or system owner removes their last role from a community,
- a system owner removes the system owner role of someone who has no community roles, or
- a community is deleted and it was their only role.

Removing a system owner keeps any community roles that person has.

Unused invites are deleted in these cases:

- When someone loses a role in a community, the unused invites they made for that community are deleted.
- When someone stops being a system owner, all the unused invites they made are deleted.
- When a user is deleted, the unused invites they made are deleted with them.
