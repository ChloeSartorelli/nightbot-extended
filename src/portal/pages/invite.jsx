import { Form, page } from './layout.jsx';
import { setFlash } from '../flash.js';
import { acceptInvite, findInvite } from '../store/invites.js';
import { signInButtons } from './invite-ui.jsx';

// The role with its article.
const ROLE_PHRASES = { admin: 'an admin', editor: 'an editor' };

const PROBLEMS = {
    invalid: ['This invite is not valid', 'The link is not correct, or the invite was revoked.', 404],
    used: ['This invite was already used', 'Ask for a new invite link.', 410],
    expired: ['This invite has expired', 'Ask for a new invite link.', 410],
};

function problemPage(c, problem) {
    const [title, text, status] = PROBLEMS[problem];
    return page(c, title, <><h1>{title}</h1><p>{text}</p></>, status);
}

// The sentence that says what the invite gives.
function describe(invite) {
    if (invite.role === 'owner') {
        return 'You can become a system owner of this service.';
    }
    return <>You can join <strong>{invite.communityName}</strong> as <strong>{ROLE_PHRASES[invite.role]}</strong>.</>;
}

// GET /invite/<token>
export async function showInvite(c) {
    const token = c.req.param('token');
    const invite = await findInvite(c.env.DB, token);
    if (!invite) {
        return problemPage(c, 'invalid');
    }
    if (invite.status !== 'valid') {
        return problemPage(c, invite.status);
    }

    const action = c.get('user')
        ? <Form method="post" action={`/invite/${token}`}><button type="submit">Accept</button></Form>
        : <><p>Sign in to accept it.</p>{signInButtons(c.env, token)}</>;
    return page(c, 'Invite', (
        <>
            <h1>You have been invited</h1>
            <p>{describe(invite)}</p>
            {action}
        </>
    ));
}

// POST /invite/<token>
export async function acceptInviteAction(c) {
    const token = c.req.param('token');
    const outcome = await acceptInvite(c.env.DB, token, c.get('user').id);
    if (outcome !== 'accepted') {
        return problemPage(c, outcome);
    }
    setFlash(c, 'success', 'Invite accepted.');
    return c.redirect('/', 303);
}
