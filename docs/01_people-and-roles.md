# People and roles

Open a community in the portal, then open its People tab.

- System owner: can do everything. System owners create, rename, and delete communities, invite and remove system owners, see and delete users, set a community's Twitch channel (in the Twitch channel tab), and edit every community. There is always at least one system owner.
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

- Admins and system owners can connect or remove the Twitch account that makes clips, and set the clip length and whether viewers can set the clip title. Editors can view the Clips page.
- With "Let viewers set the clip title" on (the default), any viewer who can use `!clip` chooses the title, and Twitch shows the clip under the connected account. Turn the setting off, or limit the user level of `!clip` in Nightbot, to prevent this.
- Edit on a clip works only for a portal user who has the connected Twitch account as a login. For everyone else, Edit is greyed out.
- The Clips page opens read-only while the Clips feature is off. The clip list has no Edit buttons then. Admins and system owners can still Remove the account.

While `TOKEN_ENCRYPTION_KEY` is not set, the Clips page of a community with Clips on shows a "Make a key" button to system owners. The browser makes the key. The portal does not send or keep it. For how to set it, see [setup step g](00_setup.md#g-set-the-secrets).

With no account connected, the Clips page has two buttons:

- "Connect with Twitch" connects the account.
- "Connect and add as my login" also adds that Twitch account to your portal account as a login, so you can edit clip titles. This lets that Twitch account sign in to the portal as you, so use it only for an account that you control. If the account is already a login of another portal user, it is not added.

Twitch always shows its approval page. Both buttons are refused when the request does not come from the portal itself.

Once an account is connected, the page has only a "Remove account" button. That button deletes the community's saved clips and asks Twitch to revoke the account's tokens. Twitch does not document that this ends every grant. To be sure, the person who connected the account can also disconnect the app in Twitch -> Settings -> Connections. To use another account, remove the current account, then connect the new one. A Twitch login added with "Connect and add as my login" stays on the portal account after "Remove account". To remove that login, unlink it on the [Account page](#account-page).

Changing or clearing the community's Twitch channel also deletes its saved clips. It clears a "Twitch refused" banner too, because that banner is about the old channel. The connected account stays.

Two banners can show on the page. One says the account must be connected again, because its stored token no longer works. The other says Twitch refused the last clip. Twitch refuses a clip when the channel turned clips off or limits who can clip, or when the account is banned or timed out in that channel.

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
