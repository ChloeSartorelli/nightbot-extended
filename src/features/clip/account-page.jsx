// The site-wide Clips account page: /clip-account. One Twitch account makes the clips for every community.
// src/portal/index.js checks the `manageClipAccount` permission of the /clip-account routes. openClipConnectLink has
// no session, so it checks the access of the user who made the link.
import { Form, page } from '../../portal/pages/layout.jsx';
import { newOAuthState, startClipConnect, startClipConnectFromLink } from '../../portal/auth/routes.jsx';
import { isFromPortal } from '../../portal/auth/fetch-site.js';
import { flashNow, redirectWithError, setFlash } from '../../portal/flash.js';
import { can } from '../../portal/permissions.js';
import { loadAccess } from '../../portal/store/users.js';
import { ALREADY_CONNECTED_MESSAGE, CLIP_ACCOUNT_URL } from './connect.js';
import {
    CONNECT_LINK_LIFETIME_MINUTES,
    bindClipConnectLink,
    createClipConnectLink,
    getClipAccount,
    getClipProvider,
    removeClipAccount,
} from './store.js';

const SETUP_MESSAGE = 'Finish the setup first, including TOKEN_ENCRYPTION_KEY (setup step g).';
const REMOVED_MESSAGE = 'Account removed, and the saved clips of every community deleted. To be sure it has no access, also disconnect the app in Twitch Connections settings.';

// Lets a system owner make a TOKEN_ENCRYPTION_KEY in the browser (see src/client/make-key.js).
// The button and the key field start hidden, so without JavaScript only the text shows.
function keyMaker() {
    return (
        <div class="key-maker" data-key-maker>
            <p>
                Make a key with <code>openssl rand -base64 32</code> or with the button. Then set it as the Worker secret TOKEN_ENCRYPTION_KEY.
                The portal does not keep the key, so keep a copy somewhere safe, apart from your database backups.
            </p>
            <button type="button" class="secondary" data-make-key hidden>Make a key</button>
            <div data-key-result hidden>
                <label>
                    New key
                    <input type="text" readonly data-key-input autocomplete="off" spellcheck="false" />
                </label>
                <button type="button" class="secondary" data-copy-key>Copy key</button>
            </div>
            <p class="visually-hidden" role="status" aria-live="polite" data-key-status></p>
        </div>
    );
}

function connectControls() {
    return (
        <>
            <p>We recommend a dedicated bot account, not anyone's personal account.</p>
            <p class="buttons">
                <a class="button" href={`${CLIP_ACCOUNT_URL}/connect`} hx-boost="false">Connect with Twitch</a>
            </p>
            <p class="muted">
                Twitch connects the account that is signed in on twitch.tv. To use another account, sign out of twitch.tv first.
            </p>
            <Form method="post" action={`${CLIP_ACCOUNT_URL}/connect-link`}>
                <button type="submit" class="secondary">Make a connect link</button>
            </Form>
            <p class="muted">
                A connect link lets you connect the bot account from a private window, without signing out of twitch.tv here.
            </p>
        </>
    );
}

function removeControls() {
    return (
        <>
            <p class="muted">Removing the account also deletes the saved clips of every community.</p>
            <Form method="post" action={`${CLIP_ACCOUNT_URL}/remove`}>
                <button type="submit" class="secondary">Remove account</button>
            </Form>
        </>
    );
}

// Shows a new connect link. It cannot be shown again.
function connectLinkNotice(env, token) {
    return (
        <div class="notice">
            <p>
                Copy this link now. It cannot be shown again. Open it in a private window or another browser where the bot
                account is signed in on twitch.tv. It works once and expires after {CONNECT_LINK_LIFETIME_MINUTES} minutes.
                Do not paste it into a chat app, because a link preview can use it up.
            </p>
            <pre>https://{env.ADMIN_HOST}/clip-connect/{token}</pre>
        </div>
    );
}

// GET /clip-account
export async function showClipAccount(c) {
    return renderClipAccount(c);
}

async function renderClipAccount(c, notice = null) {
    const account = await getClipAccount(c.env.DB);
    const hasProvider = getClipProvider(c.env) !== null;
    return page(c, 'Clips account', (
        <>
            <h1>Clips account</h1>
            {notice}
            <p>One Twitch account makes the clips for every community.</p>
            {account?.broken ? (
                <p class="banner">
                    The Twitch account for clips must be connected again. Until then, !clip does not work in any community.
                    Remove the account, then connect it again.
                </p>
            ) : null}
            <p>
                {account
                    ? <>Clips are made by the Twitch account <strong>{account.displayName}</strong>.</>
                    : 'No Twitch account is connected for clips.'}
            </p>
            {account ? removeControls() : null}
            {!account && hasProvider ? connectControls() : null}
            {hasProvider ? null : <p>{SETUP_MESSAGE}</p>}
            {c.env.TOKEN_ENCRYPTION_KEY ? null : keyMaker()}
        </>
    ));
}

// GET /clip-account/connect
// This is a GET, and another site could link to it, so it refuses a request that isFromPortal() rejects.
export async function connectClipAccount(c) {
    if (!isFromPortal(c)) {
        return redirectWithError(c, CLIP_ACCOUNT_URL, 'Use the buttons on this page to connect a Twitch account.');
    }
    if (!getClipProvider(c.env)) {
        return redirectWithError(c, CLIP_ACCOUNT_URL, SETUP_MESSAGE);
    }
    if (await getClipAccount(c.env.DB)) {
        return redirectWithError(c, CLIP_ACCOUNT_URL, ALREADY_CONNECTED_MESSAGE);
    }
    return startClipConnect(c);
}

// POST /clip-account/remove
export async function removeClipAccountAction(c) {
    await removeClipAccount(c.env);
    setFlash(c, 'success', REMOVED_MESSAGE);
    return c.redirect(CLIP_ACCOUNT_URL, 303);
}

// POST /clip-account/connect-link
export async function makeClipConnectLink(c) {
    if (!getClipProvider(c.env)) {
        return redirectWithError(c, CLIP_ACCOUNT_URL, SETUP_MESSAGE);
    }
    if (await getClipAccount(c.env.DB)) {
        return redirectWithError(c, CLIP_ACCOUNT_URL, ALREADY_CONNECTED_MESSAGE);
    }
    const token = await createClipConnectLink(c.env.DB, c.get('user').id);
    flashNow(c, 'success', 'Connect link made.');
    return renderClipAccount(c, connectLinkNotice(c.env, token));
}

// The page for a connect link that cannot be used. It does not redirect, because the window has no session.
// It never shows the token.
function connectLinkErrorPage(c, text) {
    flashNow(c, 'error', text);
    return page(c, 'Connect link failed', (
        <>
            <h1>Connect link failed</h1>
            <p><a href="/">Go home</a></p>
        </>
    ), 400);
}

// GET /clip-connect/:token
// The token is the authorisation. The route needs no session, and no isFromPortal() check, because the person pastes the link.
export async function openClipConnectLink(c) {
    if (!getClipProvider(c.env)) {
        return connectLinkErrorPage(c, SETUP_MESSAGE);
    }
    // The state is made first, because the link is bound to it. The callback gets the user from that binding.
    const state = newOAuthState();
    const userId = await bindClipConnectLink(c.env.DB, c.req.param('token'), state);
    if (userId === null) {
        return connectLinkErrorPage(c, 'This connect link has expired or was used. Make a new one on the Clips account page.');
    }
    if (await getClipAccount(c.env.DB)) {
        return connectLinkErrorPage(c, ALREADY_CONNECTED_MESSAGE);
    }
    if (!can(await loadAccess(c.env.DB, userId), 'manageClipAccount')) {
        return connectLinkErrorPage(c, 'The person who made this link no longer has access to connect the account.');
    }
    return startClipConnectFromLink(c, state);
}
