// The parts of the invite pages that more than one page uses: the table of pending invites,
// the notice with a new invite link, and the sign-in buttons.
import { ACTIONS_HEADER, Form, roleLabel, rowContext, table } from './layout.jsx';
import { INVITE_LIFETIME_DAYS } from '../store/invites.js';
import { personNames } from './names.jsx';
import { enabledProviders } from '../auth/providers.js';

// The start of the note on pages where people can be removed. The page ends the sentence.
export const REVOKE_NOTE = 'Removing someone does not cancel an invite link they hold, so revoke any pending invite';

function revokeForm(invite, revokeAction) {
    return (
        <Form method="post" action={revokeAction}>
            <input type="hidden" name="invite" value={invite.tokenHash} />
            <button type="submit" class="secondary">
                Revoke{rowContext(`${roleLabel(invite.role)} invite that expires ${invite.expiresAt} UTC`)}
            </button>
        </Form>
    );
}

// Table of pending invites. `revokeAction` is the form action for the Revoke buttons.
// `canRevoke(invite)` decides which rows get a button.
export function pendingInvitesTable(invites, revokeAction, canRevoke) {
    if (invites.length === 0) {
        return <p class="muted">No pending invites.</p>;
    }
    const rows = invites.map((invite) => {
        const createdBy = invite.createdBy === null ? 'Removed user' : personNames(invite.createdBy);
        const action = canRevoke(invite) ? revokeForm(invite, revokeAction) : null;
        return (
            <tr>
                <td>{roleLabel(invite.role)}</td>
                <td>{invite.communityName ?? 'All communities'}</td>
                <td>{createdBy}</td>
                <td>{invite.expiresAt} UTC</td>
                <td>{action}</td>
            </tr>
        );
    });
    return table(['Role', 'Community', 'Created by', 'Expires', ACTIONS_HEADER], rows);
}

// Shows a new invite link. It cannot be shown again.
export function inviteLinkNotice(env, token) {
    return (
        <div class="notice">
            <p>Invite link created. Copy it now. It cannot be shown again. It works once and expires after {INVITE_LIFETIME_DAYS} days.</p>
            <pre>https://{env.ADMIN_HOST}/invite/{token}</pre>
        </div>
    );
}

// Sign-in buttons. `invite` is an invite token to carry through sign-in, or null.
export function signInButtons(env, invite = null) {
    const providers = enabledProviders(env);
    if (providers.length === 0) {
        return <p class="error">No sign-in providers are set up.</p>;
    }
    const suffix = invite ? `?invite=${invite}` : '';
    const buttons = providers.map(
        (provider) => <a class="button" href={`/login/${provider.id}${suffix}`} hx-boost="false">Sign in with {provider.label}</a>
    );
    return <div class="buttons">{buttons}</div>;
}
