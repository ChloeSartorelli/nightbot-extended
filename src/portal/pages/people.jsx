import { ACTIONS_HEADER, Form, forbiddenPage, page, roleLabel, rowContext, table } from './layout.jsx';
import { flashNow, redirectWithError, setFlash } from '../flash.js';
import { readForm } from '../http.js';
import { parseUserId } from '../../params.js';
import { personNames, plainNames } from './names.jsx';
import { can } from '../permissions.js';
import { createInvite, findInviteByHash, listPendingInvites, revokeInvite } from '../store/invites.js';
import { getMemberRole, listMembers, removeMember } from '../store/members.js';
import { inviteLinkNotice, pendingInvitesTable, REVOKE_NOTE } from './invite-ui.jsx';

// The portal has checked that the user can view the people of this community (see index.js).

// GET /c/<community>/people
export async function showPeople(c) {
    return renderPeople(c, c.get('community'));
}

const OWNER_NOTE = 'This user is a system owner, so they can still edit every community without this role.';

function removeForm(communityId, member) {
    return (
        <Form method="post" action={`/c/${communityId}/people/remove`}>
            <input type="hidden" name="user_id" value={member.userId} />
            <button type="submit" class="danger">Remove{rowContext(plainNames(member.logins))}</button>
        </Form>
    );
}

// An owner who also has a role here keeps access without it. Say so in the row.
function ownerTag(member) {
    return member.isOwner
        ? <>{' '}<span class="tag">System owner</span><br /><span class="muted">{OWNER_NOTE}</span></>
        : null;
}

function memberTable(c, communityId, members) {
    if (members.length === 0) {
        return <p class="muted">Nobody has a role here yet.</p>;
    }
    const rows = members.map((member) => {
        const canRemove = can(c.get('access'), 'removeMember', { communityId, targetRole: member.role });
        return (
            <tr>
                <td>{personNames(member.logins)}{ownerTag(member)}</td>
                <td>{roleLabel(member.role)}</td>
                <td>{canRemove ? removeForm(communityId, member) : null}</td>
            </tr>
        );
    });
    return table(['Name', 'Role', ACTIONS_HEADER], rows);
}

function inviteForm(communityId, roles) {
    if (roles.length === 0) {
        return null;
    }
    const options = roles.map((role) => <option value={role}>{roleLabel(role)}</option>);
    return (
        <>
            <h2>Invite someone</h2>
            <Form class="stacked" method="post" action={`/c/${communityId}/people/invite`}>
                <label>Role <select name="role">{options}</select></label>
                <button type="submit">Create invite link</button>
            </Form>
        </>
    );
}

async function renderPeople(c, community, notice = null) {
    const communityId = community.id;
    const members = await listMembers(c.env.DB, communityId);
    const invites = await listPendingInvites(c.env.DB, communityId);
    const inviteRoles = ['admin', 'editor'].filter((role) => can(c.get('access'), 'invite', { role, communityId }));
    const canRevoke = (invite) => can(c.get('access'), 'invite', { role: invite.role, communityId });

    return page(c, 'People', (
        <>
            <h1>People in {community.name}</h1>
            <p><a href={`/c/${communityId}`}>Back to {community.name}</a></p>
            {notice}
            <p class="muted">System owners can also use every community.</p>
            {memberTable(c, communityId, members)}
            <p class="muted">{REVOKE_NOTE}.</p>
            {inviteForm(communityId, inviteRoles)}
            <h2>Pending invites</h2>
            {pendingInvitesTable(invites, `/c/${communityId}/people/revoke`, canRevoke)}
        </>
    ));
}

// POST /c/<community>/people/invite
export async function inviteMember(c) {
    const community = c.get('community');
    const form = await readForm(c);
    const role = form.get('role');
    if (role !== 'admin' && role !== 'editor') {
        return redirectWithError(c, `/c/${community.id}/people`, 'Choose a role: admin or editor.');
    }
    if (!can(c.get('access'), 'invite', { role, communityId: community.id })) {
        return forbiddenPage(c);
    }
    const token = await createInvite(c.env.DB, { role, communityId: community.id, createdBy: c.get('user').id });
    flashNow(c, 'success', 'Invite link created.');
    return renderPeople(c, community, inviteLinkNotice(c.env, token));
}

// POST /c/<community>/people/remove
export async function removeCommunityMember(c) {
    const community = c.get('community');
    const form = await readForm(c);
    const userId = parseUserId(form.get('user_id'));
    const targetRole = userId === null ? null : await getMemberRole(c.env.DB, community.id, userId);
    if (targetRole === null) {
        return redirectWithError(c, `/c/${community.id}/people`, 'That person does not have a role here.');
    }
    if (!can(c.get('access'), 'removeMember', { communityId: community.id, targetRole })) {
        return forbiddenPage(c);
    }
    await removeMember(c.env.DB, community.id, userId);
    setFlash(c, 'success', 'Person removed.');
    return c.redirect(`/c/${community.id}/people`, 303);
}

// POST /c/<community>/people/revoke
export async function revokeCommunityInvite(c) {
    const community = c.get('community');
    const form = await readForm(c);
    const invite = await findInviteByHash(c.env.DB, form.get('invite') ?? '');
    // The invite must belong to this community.
    if (!invite || invite.communityId !== community.id) {
        return redirectWithError(c, `/c/${community.id}/people`, 'That invite does not exist.');
    }
    if (!can(c.get('access'), 'invite', { role: invite.role, communityId: invite.communityId })) {
        return forbiddenPage(c);
    }
    await revokeInvite(c.env.DB, invite.tokenHash);
    setFlash(c, 'success', 'Invite revoked.');
    return c.redirect(`/c/${community.id}/people`, 303);
}
