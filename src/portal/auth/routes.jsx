// Sign in with Twitch or Discord: OAuth authorization code flow with PKCE and state.
// Sign-in is by invite only. See signIn() for who gets in.
import * as oauth from 'oauth4webapi';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { isFromPortal } from './fetch-site.js';
import { fetchProfile, getProvider, tokenRequestOptions } from './providers.js';
import { CLIP_SCOPE, clipConnectReturnUrl, finishClipConnect, revokeGrantedTokens } from '../../features/clip/connect.js';
import { CONNECT_LINK_OPEN_MINUTES } from '../../features/clip/store.js';
import { TOKEN_PATTERN } from '../../crypto.js';
import { logFailure } from '../../log.js';
import {
    SESSION_COOKIE,
    SESSION_MAX_AGE_SECONDS,
    createSession,
    deleteSession,
    purgeExpiredSessions,
} from './sessions.js';
import {
    addLogin,
    createFirstOwner,
    findLogin,
    isListedOwner,
    touchLogin,
} from '../store/users.js';
import { createUserFromInvite, findInvite } from '../store/invites.js';
import { COOKIE_OPTIONS } from '../http.js';
import { flashNow, redirectWithError, setFlash } from '../flash.js';
import { page } from '../pages/layout.jsx';
import { NotFoundError } from '../errors.js';

// Sent as __Host-oauth. A connect link lasts as long as the cookie after it is opened (see bindClipConnectLink).
const OAUTH_COOKIE = 'oauth';
const OAUTH_COOKIE_MAX_AGE_SECONDS = CONNECT_LINK_OPEN_MINUTES * 60;

// An expected sign-in failure. handleCallback shows the "Sign-in failed" page for it.
// Any other error is a bug or an outage, and goes to the portal's 500 page.
// `tokens` is set when the provider gave tokens before the failure.
class LoginError extends Error {
    constructor(message, { tokens = null, ...options } = {}) {
        super(message, options);
        this.name = 'LoginError';
        this.tokens = tokens;
    }
}

function requireProvider(c) {
    const provider = getProvider(c.env, c.req.param('provider'));
    if (!provider) {
        throw new NotFoundError();
    }
    return provider;
}

// GET /login/:provider[?invite=<token>]
export function startLogin(c) {
    const invite = c.req.query('invite') ?? null;
    return beginOAuth(c, requireProvider(c), {
        invite: invite !== null && TOKEN_PATTERN.test(invite) ? invite : null,
        linkUserId: null,
        clip: null,
    });
}

// GET /account/link/:provider
// Starts a sign-in that adds a login to the signed-in user. This is a GET and not a POST,
// because Chrome applies form-action 'self' to the redirect after a POST, and blocks it.
// Another site could link to this route, so the route refuses a request that isFromPortal() rejects.
// The provider also asks the person again (see linkParameters in providers.js).
export function startLink(c) {
    if (!isFromPortal(c)) {
        return redirectWithError(c, '/account', 'Use the buttons on this page to add a login.');
    }
    return beginOAuth(c, requireProvider(c), { invite: null, linkUserId: c.get('user').id, clip: null });
}

// Starts the Twitch flow that connects the site's Twitch account for clips.
// The caller has checked the permission, and that Twitch and TOKEN_ENCRYPTION_KEY are set up.
// This is a GET for the same reason as startLink().
export function startClipConnect(c) {
    const clip = { userId: c.get('user').id, fromLink: false };
    return beginOAuth(c, getProvider(c.env, 'twitch'), { invite: null, linkUserId: null, clip });
}

// Makes an OAuth state. A connect link is bound to its state before the flow starts (see startClipConnectFromLink).
export function newOAuthState() {
    return oauth.generateRandomState();
}

// Starts the same flow for a person who opened a connect link, and so has no session. `state` is the OAuth
// state that the caller bound to the link in the database. The cookie has no user: the callback gets the user from
// the database, because a person could forge the cookie.
// The caller has checked the link, the permission, and the setup.
export function startClipConnectFromLink(c, state) {
    return beginOAuth(c, getProvider(c.env, 'twitch'), { invite: null, linkUserId: null, clip: { fromLink: true }, state });
}

// Sends the browser to the provider.
// `linkUserId` is the user who is adding a login, or null for a normal sign-in.
// `clip` is { userId, fromLink: false } or { fromLink: true } for the clip connect flow, or null.
// `state` is a state that the caller made, or omitted to make one.
async function beginOAuth(c, provider, { invite, linkUserId, clip, state = oauth.generateRandomState() }) {
    const codeVerifier = oauth.generateRandomCodeVerifier();

    const authUrl = new URL(provider.as.authorization_endpoint);
    authUrl.searchParams.set('client_id', provider.clientId);
    authUrl.searchParams.set('redirect_uri', redirectUri(c.env, provider));
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('code_challenge', await oauth.calculatePKCECodeChallenge(codeVerifier));
    authUrl.searchParams.set('code_challenge_method', 'S256');
    authUrl.searchParams.set('state', state);
    authUrl.searchParams.set('scope', clip === null ? provider.scope : CLIP_SCOPE);
    // A link or a clip connect asks for more than a sign-in does, so the person must see the approval page.
    if (linkUserId !== null || clip !== null) {
        for (const [name, value] of Object.entries(provider.linkParameters)) {
            authUrl.searchParams.set(name, value);
        }
    }

    // The cookie holds the state, the PKCE verifier, and the invite, link target, or clip target.
    const saved = { provider: provider.id, state, codeVerifier, invite, link: linkUserId, clip };
    setCookie(c, OAUTH_COOKIE, JSON.stringify(saved), { ...COOKIE_OPTIONS, maxAge: OAUTH_COOKIE_MAX_AGE_SECONDS });
    return c.redirect(authUrl.href, 302);
}

// GET /callback/:provider
export async function handleCallback(c) {
    const provider = requireProvider(c);

    const saved = readSavedLogin(getCookie(c, OAUTH_COOKIE, 'host'));
    const isUsable = isValidSavedLogin(saved) && saved.provider === provider.id;
    const clip = isUsable ? saved.clip ?? null : null;
    try {
        if (!isUsable) {
            throw new LoginError('The login cookie is missing, invalid, or for another provider.');
        }
        const { profile, tokens } = await exchangeCodeForProfile(c, provider, saved);
        deleteCookie(c, OAUTH_COOKIE, COOKIE_OPTIONS);

        if (clip !== null) {
            return await finishClipConnect(c, tokens, profile, clip, saved.state);
        }
        if (saved.link !== null) {
            return await linkLogin(c, provider, profile, saved.link);
        }
        return await signIn(c, provider, profile, saved.invite);
    } catch (error) {
        if (!(error instanceof LoginError)) {
            throw error;
        }
        // The cause adds only its name, error code, and message. Never log tokens, OAuth codes, or secrets.
        const { cause } = error;
        logFailure('Login failed', error, {
            provider: provider.id,
            cause: cause ? { name: cause.name, code: cause.code, message: cause.message } : undefined,
        });
        deleteCookie(c, OAUTH_COOKIE, COOKIE_OPTIONS);
        // A clip connect that fails, for example when the person cancels at Twitch, goes back to the Clips account page.
        // A connect from a link goes to the home page, because that person has no session.
        // Tokens that Twitch gave before the failure are revoked.
        if (clip !== null) {
            await revokeGrantedTokens(c.env, error.tokens);
            return redirectWithError(c, clipConnectReturnUrl(clip), 'Twitch did not connect the account.');
        }
        flashNow(c, 'error', 'We could not sign you in.');
        return page(c, 'Sign-in failed', (
            <>
                <h1>Sign-in failed</h1>
                <p><a href="/">Try again</a></p>
            </>
        ), 400);
    }
}

// Returns null when the cookie is missing or is not JSON.
function readSavedLogin(text) {
    try {
        return JSON.parse(text);
    } catch {
        return null;
    }
}

// Signs in as the user that owns this login. Returns a redirect to the home page. A person with an
// account who opened an invite link goes back to the invite page, to accept it.
// Who gets in:
//   1. A login that is linked to a user: that user.
//   2. A login with a valid invite: a new user, who accepts the invite.
//   3. A login listed in OWNER_IDS, while nobody is an owner: a new owner.
// Anyone else is refused. No user and no session are made.
async function signIn(c, provider, profile, inviteToken) {
    const db = c.env.DB;
    let userId = (await findLogin(db, provider.id, profile.id))?.userId ?? null;
    const hadAccount = userId !== null;

    if (userId !== null) {
        await touchLogin(db, provider.id, profile.id, profile.displayName);
    } else if (inviteToken !== null && (await findInvite(db, inviteToken))?.status === 'valid') {
        userId = await createUserFromInvite(db, inviteToken, provider.id, profile);
    }
    if (userId === null && isListedOwner(c.env.OWNER_IDS, provider.id, profile.id)) {
        userId = await createFirstOwner(db, provider.id, profile);
    }
    if (userId === null) {
        return inviteRequiredPage(c);
    }

    await purgeExpiredSessions(db);
    const token = await createSession(db, userId);
    setCookie(c, SESSION_COOKIE, token, { ...COOKIE_OPTIONS, maxAge: SESSION_MAX_AGE_SECONDS });
    setFlash(c, 'success', 'Signed in.');
    // A new user has accepted the invite already. Only a person with an account needs the Accept form.
    return c.redirect(hadAccount && inviteToken !== null ? `/invite/${inviteToken}` : '/', 303);
}

// Adds the login to the user who started the link. The session is checked again here,
// because the user may have signed out or changed in the meantime.
async function linkLogin(c, provider, profile, linkUserId) {
    const user = c.get('user');
    if (!user || user.id !== linkUserId) {
        throw new LoginError('The link was started by another user, or the session ended.');
    }
    const existing = await findLogin(c.env.DB, provider.id, profile.id);
    if (existing !== null && existing.userId !== user.id) {
        return redirectWithError(c, '/account', `That ${provider.label} login already belongs to another account. It cannot be added here.`);
    }
    if (existing === null) {
        await addLogin(c.env.DB, user.id, provider.id, profile);
    } else {
        await touchLogin(c.env.DB, provider.id, profile.id, profile.displayName);
    }
    setFlash(c, 'success', existing === null ? `${provider.label} login added.` : `${provider.label} login is already linked. Its name was updated.`);
    return c.redirect('/account', 303);
}

function inviteRequiredPage(c) {
    return page(c, 'Invite needed', (
        <>
            <h1>You need an invite</h1>
            <p>Sign-in is by invite only, and this login is not linked to an account.</p>
            <p>Ask a system owner or an admin for an invite link, and open it to sign in.</p>
            <p>If you already have an account, sign in with the login you used before. Then add this login from your account page.</p>
            <p><a href="/">Go home</a></p>
        </>
    ), 403);
}

// POST /logout
export async function handleLogout(c) {
    await deleteSession(c.env.DB, getCookie(c, SESSION_COOKIE, 'host'));
    deleteCookie(c, SESSION_COOKIE, COOKIE_OPTIONS);
    setFlash(c, 'success', 'Signed out.');
    return c.redirect('/', 303);
}

// Returns { profile, tokens }. Throws a LoginError if the code exchange, the profile request, or the
// profile check fails.
async function exchangeCodeForProfile(c, provider, saved) {
    try {
        return await requestProfile(c, provider, saved);
    } catch (error) {
        if (error instanceof LoginError) {
            throw error;
        }
        throw new LoginError('The code exchange or the profile request failed.', { cause: error });
    }
}

async function requestProfile(c, provider, saved) {
    const client = { client_id: provider.clientId };
    const clientAuth = oauth.ClientSecretPost(provider.clientSecret);

    const params = oauth.validateAuthResponse(provider.as, client, new URL(c.req.url).searchParams, saved.state);
    const response = await oauth.authorizationCodeGrantRequest(
        provider.as,
        client,
        clientAuth,
        params,
        redirectUri(c.env, provider),
        saved.codeVerifier,
        tokenRequestOptions(provider)
    );
    const tokens = await oauth.processAuthorizationCodeResponse(provider.as, client, response);
    try {
        return { profile: await fetchProfile(provider, tokens.access_token), tokens };
    } catch (error) {
        throw new LoginError('The code exchange or the profile request failed.', { cause: error, tokens });
    }
}

function redirectUri(env, provider) {
    return `https://${env.ADMIN_HOST}/callback/${provider.id}`;
}

function isValidSavedLogin(saved) {
    return saved !== null
        && typeof saved === 'object'
        && typeof saved.provider === 'string'
        && typeof saved.state === 'string' && saved.state !== ''
        && typeof saved.codeVerifier === 'string' && saved.codeVerifier !== ''
        && (saved.invite === null || (typeof saved.invite === 'string' && TOKEN_PATTERN.test(saved.invite)))
        && (saved.link === null || Number.isSafeInteger(saved.link))
        && isValidSavedClip(saved);
}

// `clip` is missing in a cookie from before the clip flow existed. It must never be set with `link`,
// and the provider must be Twitch. A session flow has the user. A connect link flow must not, because the
// callback gets the user from the database.
function isValidSavedClip(saved) {
    if (saved.clip === undefined || saved.clip === null) {
        return true;
    }
    const { clip } = saved;
    if (saved.link !== null || saved.provider !== 'twitch' || typeof clip !== 'object' || typeof clip.fromLink !== 'boolean') {
        return false;
    }
    return clip.fromLink ? !Object.hasOwn(clip, 'userId') : Number.isSafeInteger(clip.userId);
}
