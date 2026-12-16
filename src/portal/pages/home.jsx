import { page } from './layout.jsx';
import { signInButtons } from './invite-ui.jsx';
import { listCommunitiesFor } from '../store/communities.js';

// GET /
export async function showHome(c) {
    if (!c.get('user')) {
        return loginPage(c);
    }

    const communities = await listCommunitiesFor(c.env.DB, c.get('access'));
    if (communities.length === 1 && !c.get('access').isOwner) {
        return c.redirect(`/c/${communities[0].id}`, 303);
    }

    const items = communities.map((community) => <li><a href={`/c/${community.id}`}>{community.name}</a></li>);
    const empty = c.get('access').isOwner
        ? <p>There are no communities yet. <a href="/communities">Create one</a>.</p>
        : <p class="muted">There are no communities yet.</p>;
    return page(c, 'Communities', (
        <>
            <h1>Communities</h1>
            {communities.length > 0 ? <ul>{items}</ul> : empty}
        </>
    ));
}

function loginPage(c) {
    return page(c, 'Sign in', (
        <>
            <h1>Sign in</h1>
            <p>Sign in to manage your communities. You need an invite link the first time you sign in.</p>
            {signInButtons(c.env)}
        </>
    ));
}
