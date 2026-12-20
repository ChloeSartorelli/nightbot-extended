// The portal: a Hono app with the security headers, method check, Origin check, sign-in check,
// and every route. Feature pages are mounted under /c/:community/<feature id>.
import { Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import { HTTPException } from 'hono/http-exception';
import { methodNotAllowed } from 'hono/method-not-allowed';
import { secureHeaders } from 'hono/secure-headers';
import { features as defaultFeatures } from '../features/index.js';
import { THUMBNAIL_HOSTS } from '../features/clip/twitch.js';
import { logFailure } from '../log.js';
import { countCapacityUse } from './store/capacity.js';
import { handleCallback, handleLogout, startLink, startLogin } from './auth/routes.jsx';
import { TOKEN_SOURCE } from '../crypto.js';
import { SLUG_SOURCE } from './slugs.js';
import { notFoundPage, serverErrorPage } from './pages/layout.jsx';
import { NotFoundError, RedirectError } from './errors.js';
import { redirectWithError } from './flash.js';
import { requirePermission } from './permissions.js';
import { SESSION_COOKIE, getSessionUser } from './auth/sessions.js';
import { FEATURE_OFF_MESSAGE, isFeatureEnabled } from '../features/settings.js';
import { loadAccess } from './store/users.js';
import { showHome } from './pages/home.jsx';
import { showFeatureSetup, showFeatureUsage } from './pages/feature-help.jsx';
import { removeChannel, saveChannel, showChannel } from './pages/channel.jsx';
import { openCommunity, rotateSecretAction, saveFeatures, showCommunity, showSecret } from './pages/community.jsx';
import {
    inviteMember,
    removeCommunityMember,
    revokeCommunityInvite,
    showPeople,
} from './pages/people.jsx';
import {
    createCommunityAction,
    deleteCommunityAction,
    renameCommunityAction,
    showCommunities,
} from './pages/communities.jsx';
import { OWNER_INVITE, inviteOwner, removeOwnerAction, revokeOwnerInvite, showOwners } from './pages/owners.jsx';
import {
    connectClipAccount,
    makeClipConnectLink,
    openClipConnectLink,
    removeClipAccountAction,
    showClipAccount,
} from '../features/clip/account-page.jsx';
import { acceptInviteAction, showInvite } from './pages/invite.jsx';
import { showAccount, unlinkAction } from './pages/account.jsx';
import { deleteUserAction, showDeleteUser, showUsers } from './pages/users.jsx';

const COMMUNITY = `:community{${SLUG_SOURCE}}`;
const ID = `:id{${SLUG_SOURCE}}`;
const USER_ID = ':id{[0-9]{1,15}}';
const TOKEN = `:token{${TOKEN_SOURCE}}`;
const PROVIDER = ':provider{[a-z]{1,20}}';

// The security headers on every response. Hono's defaults apply, except these three.
// The CSP does not allow inline styles or scripts. connect-src is for the htmx requests.
// Invite tokens are in URLs, so other sites must get no referrer. With the policy 'no-referrer', browsers
// send "Origin: null" on form posts, and the Origin check then fails. Referrer-Policy is 'same-origin' for this reason.
const securityHeaders = secureHeaders({
    contentSecurityPolicy: {
        defaultSrc: ["'none'"],
        scriptSrc: ["'self'"],
        connectSrc: ["'self'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'", ...THUMBNAIL_HOSTS.map((host) => `https://${host}`)],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        baseUri: ["'none'"],
    },
    referrerPolicy: 'same-origin',
    strictTransportSecurity: 'max-age=31536000; includeSubDomains',
});

async function noStore(c, next) {
    await next();
    c.res.headers.set('Cache-Control', 'no-store');
}

// For an htmx POST with a response that is not a redirect, this sets HX-Push-Url: false.
// Examples of such responses are a form with errors and a page that shows a secret once.
// The POST URL then stays out of the address bar. A reload of that URL would be a GET.
async function noPostUrlInHistory(c, next) {
    await next();
    const isHtmxPost = c.req.method === 'POST' && c.req.header('HX-Request') === 'true';
    const isRedirect = c.res.status >= 300 && c.res.status < 400;
    if (isHtmxPost && !isRedirect) {
        c.res.headers.set('HX-Push-Url', 'false');
    }
}

const SAFE_METHODS = ['GET', 'HEAD', 'OPTIONS'];

// Every other method must come from this site.
// hono/csrf is not used: it skips requests that are not form posts, and it accepts a missing
// Origin when Sec-Fetch-Site says same-origin. Here, the Origin must always match exactly.
async function requireSameOrigin(c, next) {
    if (!SAFE_METHODS.includes(c.req.method) && c.req.header('Origin') !== `https://${c.env.ADMIN_HOST}`) {
        return c.text('Forbidden', 403);
    }
    await next();
}

// Returns the capacity counts for the banner, or null if they cannot be read.
// A failure (for example, migrations not run yet) hides the capacity banners but must not break the page.
async function loadCapacityUse(db) {
    try {
        return await countCapacityUse(db);
    } catch (error) {
        logFailure('Capacity count failed', error);
        return null;
    }
}

// Sets the variables that handlers read:
//   features  The feature registry (id -> feature).
//   user      The signed-in user { id, displayName, ... }, or null.
//   access    { userId, isOwner, roles } for that user, or null. See permissions.js.
//   featureIsOn  On a feature page: false when the feature is off and the page is one that stays open.
//   twitchChannelCount  The number of communities with a Twitch channel, for owners. Otherwise null.
function loadSession(features) {
    return async (c, next) => {
        c.set('features', features);
        const user = await getSessionUser(c.env.DB, getCookie(c, SESSION_COOKIE, 'host'));
        c.set('user', user);
        const access = user ? await loadAccess(c.env.DB, user.id) : null;
        c.set('access', access);
        const counts = access?.isOwner ? await loadCapacityUse(c.env.DB) : null;
        c.set('twitchChannelCount', counts?.twitchChannels ?? null);
        await next();
    };
}

// Route middleware: signed-out visitors go to the home page.
function requireUser(c, next) {
    return c.get('user') ? next() : c.redirect('/', 303);
}

// True if the request is for a page that the feature keeps while it is off. `prefix` is the feature's URL.
// The main page (GET /) always stays. The feature's `availableWhenOff` list adds other routes.
function isAvailableWhenOff(c, feature, prefix) {
    const method = c.req.method === 'HEAD' ? 'GET' : c.req.method;
    const path = c.req.path.slice(prefix.length) || '/';
    const route = `${method} ${path}`;
    return route === 'GET /' || (feature.availableWhenOff ?? []).includes(route);
}

// Creates the portal. `features` can be replaced in tests.
export function createPortal(features = defaultFeatures) {
    const app = new Hono();

    // A path that has a route for another method gets a 405. A path with no route gets the 404 page.
    app.use(securityHeaders, noStore, noPostUrlInHistory, methodNotAllowed({ app }), requireSameOrigin, loadSession(features));

    app.notFound((c) => notFoundPage(c));
    app.onError((error, c) => {
        if (error instanceof HTTPException) {
            return error.getResponse();
        }
        if (error instanceof NotFoundError) {
            return notFoundPage(c);
        }
        if (error instanceof RedirectError) {
            return redirectWithError(c, error.href, error.message);
        }
        logFailure('Request failed', error);
        return serverErrorPage(c);
    });

    app.get('/', showHome);
    app.get(`/login/${PROVIDER}`, startLogin);
    app.get(`/callback/${PROVIDER}`, handleCallback);
    app.post('/logout', handleLogout);
    app.get(`/invite/${TOKEN}`, showInvite);
    app.post(`/invite/${TOKEN}`, requireUser, acceptInviteAction);

    app.get('/account', requireUser, showAccount);
    app.get(`/account/link/${PROVIDER}`, requireUser, startLink);
    app.post('/account/unlink', requireUser, unlinkAction);

    const manageCommunities = [requireUser, requirePermission('manageCommunities')];
    app.get('/communities', ...manageCommunities, showCommunities);
    app.post('/communities/create', ...manageCommunities, createCommunityAction);
    app.post(`/communities/${ID}/rename`, ...manageCommunities, renameCommunityAction);
    app.post(`/communities/${ID}/delete`, ...manageCommunities, deleteCommunityAction);

    const manageOwners = [requireUser, requirePermission('manageOwners')];
    const inviteOwners = [requireUser, requirePermission('invite', () => OWNER_INVITE)];
    app.get('/owners', ...manageOwners, showOwners);
    app.post('/owners/invite', ...inviteOwners, inviteOwner);
    app.post('/owners/remove', ...manageOwners, removeOwnerAction);
    app.post('/owners/revoke', ...inviteOwners, revokeOwnerInvite);

    const manageClipAccount = [requireUser, requirePermission('manageClipAccount')];
    app.get('/clip-account', ...manageClipAccount, showClipAccount);
    app.get('/clip-account/connect', ...manageClipAccount, connectClipAccount);
    app.post('/clip-account/connect-link', ...manageClipAccount, makeClipConnectLink);
    app.post('/clip-account/remove', ...manageClipAccount, removeClipAccountAction);
    // No session: the one-time token made by connect-link is the authorisation.
    app.get(`/clip-connect/${TOKEN}`, openClipConnectLink);

    const manageUsers = [requireUser, requirePermission('manageUsers')];
    app.get('/users', ...manageUsers, showUsers);
    app.get(`/users/${USER_ID}/delete`, ...manageUsers, showDeleteUser);
    app.post(`/users/${USER_ID}/delete`, ...manageUsers, deleteUserAction);

    // Everything under /c/:community needs a signed-in user who can open that community.
    // The pattern with /* also matches /c/:community itself.
    app.use(`/c/${COMMUNITY}/*`, requireUser, openCommunity);
    app.get(`/c/${COMMUNITY}`, showCommunity);
    const rotate = requirePermission('rotateSecret', (c) => ({ communityId: c.get('community').id }));
    app.get(`/c/${COMMUNITY}/secret`, rotate, showSecret);
    app.post(`/c/${COMMUNITY}/secret/rotate`, rotate, rotateSecretAction);

    const setChannel = requirePermission('setTwitchChannel');
    app.get(`/c/${COMMUNITY}/channel`, setChannel, (c) => showChannel(c));
    app.post(`/c/${COMMUNITY}/channel`, setChannel, saveChannel);
    app.post(`/c/${COMMUNITY}/channel/remove`, setChannel, removeChannel);

    app.post(
        `/c/${COMMUNITY}/features`,
        requirePermission('manageFeatures', (c) => ({ communityId: c.get('community').id })),
        saveFeatures,
    );

    // The setup and usage pages of a feature open even when the feature is off.
    app.get(`/c/${COMMUNITY}/features/${ID}/setup`, showFeatureSetup);
    app.get(`/c/${COMMUNITY}/features/${ID}/usage`, showFeatureUsage);

    const viewPeople = requirePermission('viewPeople', (c) => ({ communityId: c.get('community').id }));
    app.get(`/c/${COMMUNITY}/people`, viewPeople, showPeople);
    app.post(`/c/${COMMUNITY}/people/invite`, viewPeople, inviteMember);
    app.post(`/c/${COMMUNITY}/people/remove`, viewPeople, removeCommunityMember);
    app.post(`/c/${COMMUNITY}/people/revoke`, viewPeople, revokeCommunityInvite);

    // Feature pages. Each feature adds its routes to its own Hono app. See src/features/index.js.
    for (const feature of Object.values(features)) {
        if (feature.portal) {
            // A feature that is off for the community has no pages, except its main page (GET /) and the routes in its
            // `availableWhenOff` list ("METHOD /path" in the feature's own app). `featureIsOn` tells those pages.
            app.use(`/c/${COMMUNITY}/${feature.id}/*`, async (c, next) => {
                const community = c.get('community');
                const isOn = await isFeatureEnabled(c.env.DB, community.id, feature.id);
                if (!isOn && !isAvailableWhenOff(c, feature, `/c/${community.id}/${feature.id}`)) {
                    return notFoundPage(c, FEATURE_OFF_MESSAGE);
                }
                c.set('feature', feature);
                c.set('featureIsOn', isOn);
                await next();
            });
            const featureApp = new Hono();
            feature.portal(featureApp);
            app.route(`/c/${COMMUNITY}/${feature.id}`, featureApp);
        }
    }

    return app;
}

const defaultPortal = createPortal();

export function handlePortalRequest(request, env) {
    return defaultPortal.fetch(request, env);
}
