# People and roles

Open a community in the portal, then People.

- Owner: can do everything. Owners create, rename, and delete communities, invite and remove owners, see and delete users, and edit every community. There is always at least one owner.
- Admin: can edit their community, turn its features on or off, rotate its secret, and invite and remove editors in it. Admins cannot touch other admins or owners.
- Editor: can edit their community only.

A person has one role in a community. An admin can do everything an editor can.

To add someone:

1. Create an invite link in the portal. The link is shown once, works once, and expires after 7 days.
2. Send the link to the person.
3. They open it. If they have no account yet, they sign in, and the invite is accepted at once. If they have an account, they sign in and press Accept.

You can revoke a pending invite from the same page. If someone accepts an invite for a lower role than they already have, they keep the higher role.

Invite links stay valid after you remove the person who holds one. Revoke any invite that they still have.

Whoever creates a community or rotates its secret sees the secret once. After you remove an owner or an admin, rotate the secrets they could have seen.

An owner who also has a role in a community shows on the People page with an "Owner" tag. Removing their role does not remove their access, because owners can use every community.

Sign-in is by invite only. The first time, a person needs an invite link. After that, they sign in with the same login. The very first owner is the exception ([setup step i](setup.md#i-make-yourself-the-first-owner)). Someone who signs in with a login that is not linked to a user, and has no valid invite, is refused. No user is made.

The portal shows one chip for each distinct name a person has. The mark on a chip is "T" for a Twitch name and "D" for a Discord name. A chip shows "TD" when the Twitch and Discord names are the same. Hover over, tab to, or tap a chip to see the provider and the provider ID.

## Account page

Everyone who is signed in has an Account page (the link is in the header). It lists their logins. Use it to:

- Add a login. Press "Add Twitch login" or "Add Discord login". You sign in with that provider, and the login is added to your account. If that login already belongs to another user, it is refused.
- Unlink a login. You can only unlink your own, and only when you have more than one.

So a person who has an account through Twitch can add their Discord login, and then sign in with either one. If a person with an account signs in with a new, unlinked login, they are refused. They need to sign in with the old login and add the new one from the Account page.

## Users page (owners only)

Owners have a Users page. It lists every user with their names, owner flag, and community roles. An owner can delete a user, after a confirm step. Deleting a user also deletes their logins, their sessions, and their unused invites (see [Who gets deleted automatically](#who-gets-deleted-automatically)). You cannot delete yourself, or the last owner.

## Who gets deleted automatically

A user is deleted when they have no owner flag and no community role. This happens when:

- an admin or owner removes their last role from a community,
- an owner removes the owner flag of someone who has no community roles, or
- a community is deleted and it was their only role.

Removing an owner keeps any community roles that person has.

Unused invites are deleted in these cases:

- When someone loses a role in a community, the unused invites they made for that community are deleted.
- When someone loses the owner flag, all the unused invites they made are deleted.
- When a user is deleted, the unused invites they made are deleted with them.
