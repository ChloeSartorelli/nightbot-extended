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
