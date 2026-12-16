import { ACTIONS_HEADER, Form, page, roleLabel, rowContext, table } from './layout.jsx';
import { personNames, plainNames } from './names.jsx';
import { redirectWithError, setFlash } from '../flash.js';
import { parseUserId } from '../../params.js';
import { deleteUser, listUsers } from '../store/users.js';
import { REVOKE_NOTE } from './invite-ui.jsx';

// The portal has checked the manageUsers permission of these routes (see index.js).

function userRow(user, ownUserId) {
    const roles = user.roles.map((role) => <li>{role.communityName}: {roleLabel(role.role)}</li>);
    const rolesCell = roles.length > 0 ? <ul class="plain">{roles}</ul> : <span class="muted">None</span>;
    const action = user.userId === ownUserId
        ? <span class="muted">You</span>
        : <a href={`/users/${user.userId}/delete`}>Delete{rowContext(plainNames(user.logins))}</a>;
    return (
        <tr>
            <td>{personNames(user.logins)}</td>
            <td>{user.isOwner ? 'Yes' : 'No'}</td>
            <td>{rolesCell}</td>
            <td>{action}</td>
        </tr>
    );
}

// GET /users
export async function showUsers(c) {
    const users = await listUsers(c.env.DB);
    const rows = users.map((user) => userRow(user, c.get('user').id));
    return page(c, 'Users', (
        <>
            <h1>Users</h1>
            <p>Everyone who can sign in. A user with no owner flag and no community role is deleted automatically.</p>
            {table(['Name', 'Owner', 'Communities', ACTIONS_HEADER], rows)}
        </>
    ));
}

// Returns { user } for the user in the path, or { failure } with the error Response to send.
// Nobody can delete themselves.
async function loadDeletableUser(c) {
    const userId = parseUserId(c.req.param('id'));
    const user = (await listUsers(c.env.DB)).find((entry) => entry.userId === userId);
    if (!user) {
        return { failure: redirectWithError(c, '/users', 'That user does not exist.') };
    }
    if (user.userId === c.get('user').id) {
        return { failure: redirectWithError(c, '/users', 'You cannot delete yourself.') };
    }
    return { user };
}

// GET /users/:id/delete
// Asks for confirmation, like the other deletes.
export async function showDeleteUser(c) {
    const { user, failure } = await loadDeletableUser(c);
    if (failure) {
        return failure;
    }
    return page(c, 'Delete user', (
        <>
            <h1>Delete this user?</h1>
            <p>{personNames(user.logins)}</p>
            <p>This deletes the user, their logins, their sessions, and the invites they made that are not used yet. It cannot be undone.</p>
            <p class="muted">{REVOKE_NOTE} on the community's People page or on the Owners page.</p>
            <Form method="post" action={`/users/${user.userId}/delete`}>
                <div class="buttons"><button type="submit" class="danger">Delete</button> <a href="/users">Cancel</a></div>
            </Form>
        </>
    ));
}

// POST /users/:id/delete
export async function deleteUserAction(c) {
    const { user, failure } = await loadDeletableUser(c);
    if (failure) {
        return failure;
    }
    if (!(await deleteUser(c.env.DB, user.userId))) {
        return redirectWithError(c, '/users', 'That user does not exist, or is the last owner. There must always be one owner.');
    }
    setFlash(c, 'success', 'User deleted.');
    return c.redirect('/users', 303);
}
