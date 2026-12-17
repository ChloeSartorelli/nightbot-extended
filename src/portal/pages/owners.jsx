import { ACTIONS_HEADER, Form, page, rowContext, table } from './layout.jsx';
import { personNames, plainNames } from './names.jsx';
import { flashNow, redirectWithError, setFlash } from '../flash.js';
import { readForm } from '../http.js';
import { parseUserId } from '../../params.js';
import { createInvite, findInviteByHash, listPendingInvites, revokeInvite } from '../store/invites.js';
import { listOwners, removeOwner } from '../store/members.js';
import { inviteLinkNotice, pendingInvitesTable, REVOKE_NOTE } from './invite-ui.jsx';

// The invite that an owner creates for another owner. It has no community.
export const OWNER_INVITE = { role: 'owner', communityId: null };

// The portal has checked the permissions of these routes (see index.js).

// GET /owners
export async function showOwners(c) {
    return renderOwners(c);
}

async function renderOwners(c, notice = null) {
    const owners = await listOwners(c.env.DB);
    const invites = await listPendingInvites(c.env.DB, null);
    const rows = owners.map((owner) => (
        <tr>
            <td>{personNames(owner.logins)}</td>
            <td>
                <Form method="post" action="/owners/remove">
                    <input type="hidden" name="user_id" value={owner.userId} />
                    <button type="submit" class="danger">Remove{rowContext(plainNames(owner.logins))}</button>
                </Form>
            </td>
        </tr>
    ));
    return page(c, 'System owners', (
        <>
            <h1>System owners</h1>
            {notice}
            <p>System owners can do everything, in every community. There must always be at least one.</p>
            {table(['Name', ACTIONS_HEADER], rows)}
            <p class="muted">{REVOKE_NOTE}.</p>
            <h2>Invite a system owner</h2>
            <Form class="stacked" method="post" action="/owners/invite"><button type="submit">Create invite link</button></Form>
            <h2>Pending invites</h2>
            {pendingInvitesTable(invites, '/owners/revoke', () => true)}
        </>
    ));
}

// POST /owners/invite
export async function inviteOwner(c) {
    const token = await createInvite(c.env.DB, { ...OWNER_INVITE, createdBy: c.get('user').id });
    flashNow(c, 'success', 'Invite link created.');
    return renderOwners(c, inviteLinkNotice(c.env, token));
}

// POST /owners/remove
export async function removeOwnerAction(c) {
    const form = await readForm(c);
    const userId = parseUserId(form.get('user_id'));
    if (userId === null || !(await removeOwner(c.env.DB, userId))) {
        return redirectWithError(c, '/owners', 'That person is not a system owner, or is the last one. There must always be one system owner.');
    }
    setFlash(c, 'success', 'System owner removed.');
    return c.redirect('/owners', 303);
}

// POST /owners/revoke
export async function revokeOwnerInvite(c) {
    const form = await readForm(c);
    const invite = await findInviteByHash(c.env.DB, form.get('invite') ?? '');
    if (!invite || invite.role !== 'owner') {
        return redirectWithError(c, '/owners', 'That invite does not exist.');
    }
    await revokeInvite(c.env.DB, invite.tokenHash);
    setFlash(c, 'success', 'Invite revoked.');
    return c.redirect('/owners', 303);
}
