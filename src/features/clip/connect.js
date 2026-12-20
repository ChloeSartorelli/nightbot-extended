// The end of the flow that connects the site's Twitch account for clips. src/portal/auth/routes.jsx starts the
// flow and calls finishClipConnect() from the Twitch callback. Never log tokens.
import { getProvider } from '../../portal/auth/providers.js';
import { can } from '../../portal/permissions.js';
import { redirectWithError, setFlash } from '../../portal/flash.js';
import { logFailure } from '../../log.js';
import { loadAccess } from '../../portal/store/users.js';
import { claimClipConnectLink, saveClipAccount } from './store.js';
import { isUsableToken, revokeTokens, storedTokensFrom } from './twitch.js';

export const CLIP_SCOPE = 'clips:edit';

export const CLIP_ACCOUNT_URL = '/clip-account';
export const ALREADY_CONNECTED_MESSAGE = 'A Twitch account is already connected. Remove it first.';

// Revokes the tokens that Twitch just gave, best effort. Never throws. Treats a token that is not usable as missing.
// Used when the connect is refused, so that Twitch does not keep a grant that nothing uses.
export async function revokeGrantedTokens(env, tokens) {
    const provider = getProvider(env, 'twitch');
    if (!provider) {
        return;
    }
    const accessToken = isUsableToken(tokens?.access_token) ? tokens.access_token : null;
    const refreshToken = isUsableToken(tokens?.refresh_token) ? tokens.refresh_token : null;
    await revokeTokens(provider, { accessToken, refreshToken });
}

// Returns where to send the person after a connect. A person who opened a connect link has no portal session,
// so the home page is the only page that works for them. `saved` is the `clip` field of the login cookie.
export function clipConnectReturnUrl(saved) {
    return saved.fromLink === true ? '/' : CLIP_ACCOUNT_URL;
}

// Returns a redirect if the person can no longer do this, or null. The user and the permission
// can change while the person is at Twitch. `saved` is the `clip` field of the login cookie, and `state` is the OAuth state.
async function refuseIfNotAllowed(c, saved, state) {
    return saved.fromLink === true ? refuseLinkFlow(c, state) : refuseSessionFlow(c, saved);
}

// A person who opened a connect link has no session. The user who made the link comes from the database, where the
// link is bound to the OAuth state. The cookie could be forged, so it has no say.
async function refuseLinkFlow(c, state) {
    const userId = await claimClipConnectLink(c.env.DB, state);
    if (userId === null) {
        return redirectWithError(c, '/', 'The Twitch account was not connected. The connect link has expired or was used.');
    }
    if (can(await loadAccess(c.env.DB, userId), 'manageClipAccount')) {
        return null;
    }
    return redirectWithError(c, '/', NOT_ALLOWED_MESSAGE);
}

function refuseSessionFlow(c, saved) {
    const user = c.get('user');
    const access = c.get('access');
    const canManage = user && access !== null && can(access, 'manageClipAccount');
    if (canManage && user.id === saved.userId) {
        return null;
    }
    return redirectWithError(c, canManage ? CLIP_ACCOUNT_URL : '/', NOT_ALLOWED_MESSAGE);
}

const NOT_ALLOWED_MESSAGE = 'The Twitch account was not connected. Your access changed while you were at Twitch.';
const NOT_GRANTED_MESSAGE = 'Twitch did not give permission to make clips. Try again.';
const UNUSABLE_ANSWER_MESSAGE = 'Twitch sent an answer that could not be used, so the account was not connected. Try again.';

// Turns the token answer of Twitch into the tokens to store (see storedTokensFrom()). Returns { grant }, or
// { message } with the error to show if the answer is not usable or Twitch did not give the clips:edit permission.
function readGrant(tokens) {
    let stored;
    try {
        stored = storedTokensFrom(tokens);
    } catch (error) {
        logFailure('Clip token answer not usable', error);
        return { message: UNUSABLE_ANSWER_MESSAGE };
    }
    const scopes = typeof tokens.scope === 'string' ? tokens.scope.split(' ') : [];
    if (!scopes.includes(CLIP_SCOPE)) {
        return { message: NOT_GRANTED_MESSAGE };
    }
    return { grant: stored };
}

// Runs after Twitch has given the tokens. `saved` is { userId, fromLink } (`userId` only
// for a session flow) from the login cookie, and `state` is the OAuth state. Returns a redirect. If the connect is refused or fails, the new tokens are revoked.
export async function finishClipConnect(c, tokens, profile, saved, state) {
    let result;
    try {
        result = await connectAccount(c, tokens, profile, saved, state);
    } catch (error) {
        // An unexpected error must not leave a grant that nothing uses.
        await revokeGrantedTokens(c.env, tokens);
        throw error;
    }
    if (!result.isSaved) {
        await revokeGrantedTokens(c.env, tokens);
    }
    return result.redirect;
}

// Returns { redirect, isSaved }. `isSaved` is true only if the account is now connected.
async function connectAccount(c, tokens, profile, saved, state) {
    const refuse = (redirect) => ({ redirect, isSaved: false });
    const returnUrl = clipConnectReturnUrl(saved);

    // Check access first. A person who lost access must not be sent to the Clips account page.
    const refusal = await refuseIfNotAllowed(c, saved, state);
    if (refusal) {
        return refuse(refusal);
    }
    const { grant, message } = readGrant(tokens);
    if (!grant) {
        return refuse(redirectWithError(c, returnUrl, message));
    }

    // Save the account. It is refused if another account was connected in the meantime.
    let isSaved;
    try {
        isSaved = await saveClipAccount(c.env, {
            twitchUserId: profile.id,
            displayName: profile.displayName,
            ...grant,
        });
    } catch (error) {
        logFailure('Clip account save failed', error);
        return refuse(redirectWithError(c, returnUrl, 'The Twitch account was not connected, because of an error. Try again.'));
    }
    if (!isSaved) {
        return refuse(redirectWithError(c, returnUrl, ALREADY_CONNECTED_MESSAGE));
    }

    setFlash(c, 'success', `Connected as ${profile.displayName}.`);
    return { redirect: c.redirect(returnUrl, 303), isSaved: true };
}
