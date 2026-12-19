// The end of the flow that connects a Twitch account for clips. src/portal/auth/routes.jsx starts the
// flow and calls finishClipConnect() from the Twitch callback. Never log tokens.
import { getProvider } from '../../portal/auth/providers.js';
import { can } from '../../portal/permissions.js';
import { redirectWithError, setFlash } from '../../portal/flash.js';
import { getCommunity } from '../../portal/store/communities.js';
import { addLogin, findLogin, touchLogin } from '../../portal/store/users.js';
import { isFeatureEnabled } from '../settings.js';
import { logFailure } from '../../log.js';
import { CLIP_FEATURE_ID } from './index.js';
import { saveClipAccount } from './store.js';
import { isUsableToken, revokeTokens, storedTokensFrom } from './twitch.js';

export const CLIP_SCOPE = 'clips:edit';

export const clipUrl = (communityId) => `/c/${communityId}/clip`;
export const ALREADY_CONNECTED_MESSAGE = 'A Twitch account is already connected. Remove it first.';

// Adds the Twitch account as a login of the user. Returns true if the login is this user's after the call,
// or false if it belongs to another user (nothing changes then).
async function addTwitchLogin(db, userId, profile) {
    const existing = await findLogin(db, 'twitch', profile.id);
    if (existing === null) {
        await addLogin(db, userId, 'twitch', profile);
        return true;
    }
    if (existing.userId !== userId) {
        return false;
    }
    await touchLogin(db, 'twitch', profile.id, profile.displayName);
    return true;
}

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

// Returns a redirect if the person can no longer do this, or null. The user, the permission,
// and the feature can change while the person is at Twitch.
async function refuseIfNotAllowed(c, saved) {
    const db = c.env.DB;
    const user = c.get('user');
    const access = c.get('access');
    const communityId = saved.communityId;

    const community = user ? await getCommunity(db, communityId) : null;
    const canOpen = community !== null && access !== null && can(access, 'editCommunity', { communityId });
    const allowed = canOpen
        && user.id === saved.userId
        && can(access, 'manageFeatures', { communityId })
        && await isFeatureEnabled(db, communityId, CLIP_FEATURE_ID);
    if (allowed) {
        return null;
    }
    return redirectWithError(c, canOpen ? `/c/${communityId}` : '/', 'The Twitch account was not connected. Your access or the Clips setting changed while you were at Twitch.');
}

const NOT_GRANTED_MESSAGE = 'Twitch did not give permission to make clips. Try again.';

// Turns the token answer of Twitch into the tokens to store (see storedTokensFrom()). Returns null if the
// answer is not usable, or if Twitch did not give the clips:edit permission.
function readGrant(tokens) {
    const scopes = typeof tokens.scope === 'string' ? tokens.scope.split(' ') : [];
    try {
        const stored = storedTokensFrom(tokens);
        return scopes.includes(CLIP_SCOPE) ? stored : null;
    } catch {
        return null;
    }
}

// Runs after Twitch has given the tokens. `saved` is { communityId, userId, addLogin } from the
// login cookie. Returns a redirect. If the connect is refused or fails, the new tokens are revoked.
export async function finishClipConnect(c, tokens, profile, saved) {
    let result;
    try {
        result = await connectAccount(c, tokens, profile, saved);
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
async function connectAccount(c, tokens, profile, saved) {
    const communityId = saved.communityId;
    const refuse = (redirect) => ({ redirect, isSaved: false });

    // Check access first. A person who lost access must not be sent to the Clips page.
    const refusal = await refuseIfNotAllowed(c, saved);
    if (refusal) {
        return refuse(refusal);
    }
    const grant = readGrant(tokens);
    if (grant === null) {
        return refuse(redirectWithError(c, clipUrl(communityId), NOT_GRANTED_MESSAGE));
    }

    // Save the account. It is refused if another account was connected in the meantime.
    let isSaved;
    try {
        isSaved = await saveClipAccount(c.env, communityId, {
            twitchUserId: profile.id,
            displayName: profile.displayName,
            ...grant,
        });
    } catch (error) {
        logFailure('Clip account save failed', error);
        return refuse(redirectWithError(c, clipUrl(communityId), 'The Twitch account was not connected, because of an error. Try again.'));
    }
    if (!isSaved) {
        return refuse(redirectWithError(c, clipUrl(communityId), ALREADY_CONNECTED_MESSAGE));
    }

    // Add the account as a login if the person asked for it. The account stays connected if this fails.
    let message = `Connected as ${profile.displayName}.`;
    if (saved.addLogin) {
        message += await loginMessage(c, profile);
    }
    setFlash(c, 'success', message);
    return { redirect: c.redirect(clipUrl(communityId), 303), isSaved: true };
}

// Adds the login and returns the sentence for the success message.
async function loginMessage(c, profile) {
    try {
        return await addTwitchLogin(c.env.DB, c.get('user').id, profile)
            ? ' You can now sign in with this Twitch account.'
            : ' This Twitch account is already a login of another portal user, so it was not added to your account.';
    } catch (error) {
        logFailure('Twitch login add failed', error);
        return ' The login was not added to your account because of an error.';
    }
}
