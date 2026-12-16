import { getCookie } from 'hono/cookie';
import { ACTIONS_HEADER, Form, page, table } from './layout.jsx';
import { redirectWithError, setFlash } from '../flash.js';
import { readForm } from '../http.js';
import { enabledProviders, providerLabel } from '../auth/providers.js';
import { SESSION_COOKIE, deleteOtherSessions } from '../auth/sessions.js';
import { listLogins, removeLogin } from '../store/users.js';

function unlinkForm(login) {
    return (
        <Form method="post" action="/account/unlink">
            <input type="hidden" name="provider" value={login.provider} />
            <input type="hidden" name="provider_user_id" value={login.providerUserId} />
            <button type="submit" class="secondary">
                Unlink<span class="visually-hidden"> {providerLabel(login.provider)} login {login.displayName}</span>
            </button>
        </Form>
    );
}

// Buttons for each enabled provider that is not linked yet.
function addLoginButtons(c, logins) {
    const linked = new Set(logins.map((login) => login.provider));
    const buttons = [];
    for (const provider of enabledProviders(c.env)) {
        if (!linked.has(provider.id)) {
            buttons.push(<a class="button" href={`/account/link/${provider.id}`} hx-boost="false">Add {provider.label} login</a>);
        }
    }
    return buttons.length > 0 ? <><h2>Add a login</h2><div class="buttons">{buttons}</div></> : null;
}

// GET /account
export async function showAccount(c) {
    const logins = await listLogins(c.env.DB, c.get('user').id);
    const canUnlink = logins.length > 1;

    const rows = logins.map((login) => (
        <tr>
            <td>{providerLabel(login.provider)}</td>
            <td>{login.displayName}</td>
            <td>{login.provider}:{login.providerUserId}</td>
            <td>{canUnlink ? unlinkForm(login) : null}</td>
        </tr>
    ));

    return page(c, 'Account', (
        <>
            <h1>Your account</h1>
            <p>You can sign in with any of these logins. They all open the same account.</p>
            {table(['Provider', 'Name', 'ID', ACTIONS_HEADER], rows)}
            {addLoginButtons(c, logins)}
        </>
    ));
}

// POST /account/unlink
// Other sessions of this user end, so a session that someone else holds cannot keep using the account.
export async function unlinkAction(c) {
    const form = await readForm(c);
    const user = c.get('user');
    const removed = await removeLogin(c.env.DB, user.id, form.get('provider') ?? '', form.get('provider_user_id') ?? '');
    if (!removed) {
        return redirectWithError(c, '/account', 'That login cannot be unlinked. It is not yours, or it is your only login.');
    }
    await deleteOtherSessions(c.env.DB, user.id, getCookie(c, SESSION_COOKIE, 'host'));
    setFlash(c, 'success', 'Login unlinked.');
    return c.redirect('/account', 303);
}
