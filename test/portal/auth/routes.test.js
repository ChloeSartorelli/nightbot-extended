import { expect, test, vi } from 'vitest';
import * as oauth from 'oauth4webapi';
import { sha256Hex } from '../../../src/crypto.js';
import { createSession, getSessionUser } from '../../../src/portal/auth/sessions.js';
import { findLogin, listLogins, loadAccess, removeLogin } from '../../../src/portal/store/users.js';
import { removeOwner } from '../../../src/portal/store/members.js';
import { createPortal } from '../../../src/portal/index.js';
import { ADMIN_ORIGIN, count, expectErrorRedirect, flashHtml, get, makePortalEnv, post, signIn, withFlashCookie } from '../../helpers/portal.js';
import { createCommunity } from '../../helpers/communities.js';
import { connectLinkRows, expireConnectLinks } from '../../helpers/clip.js';
import { createClipConnectLink, getClipAccessToken, getClipAccount, saveClipAccount } from '../../../src/features/clip/store.js';
import { inviteState, insertInvite } from '../../helpers/invites.js';
import { addLoginRow, makeUser } from '../../helpers/users.js';
import { network } from '../../network.js';
import { TOKEN_URLS, PROFILE_URLS, mockProviders, twitchRevokeHandler } from '../../helpers/provider-api.js';

const portal = createPortal();
const FROM_PORTAL = { 'Sec-Fetch-Site': 'same-origin' };
// The browser sends this on the redirect from the provider back to the portal.
const FROM_PROVIDER = { 'Sec-Fetch-Site': 'cross-site' };

// The login data that a start request put into the cookie. `cookie` is "name=value".
function readSaved(cookie) {
    return JSON.parse(decodeURIComponent(cookie.split('=')[1]));
}

// Starts a login and returns what the browser would keep.
async function begin(env, provider, query = '') {
    const { response } = await get(env, `/login/${provider}${query}`);
    const setCookie = response.headers.getSetCookie()[0];
    const cookie = setCookie.split(';')[0];
    const location = new URL(response.headers.get('Location'));
    return { response, setCookie, cookie, location, state: location.searchParams.get('state') };
}

async function callback(env, provider, { code = 'code-123', state, cookie, headers }) {
    const query = new URLSearchParams({ ...(code ? { code } : {}), ...(state ? { state } : {}) });
    return callbackAt(env, `/callback/${provider}?${query}`, cookie, headers);
}

// Returns the Response with its body unread.
function callbackAt(env, path, cookie, extraHeaders = {}) {
    const headers = { ...(cookie ? { Cookie: cookie } : {}), ...extraHeaders };
    return portal.fetch(new Request(`${ADMIN_ORIGIN}${path}`, { headers }), env);
}

function errorCalls() {
    return vi.spyOn(console, 'error').mockImplementation(() => {});
}

async function assertSignInFailed(response, env, { sessions = 0 } = {}) {
    expect(response.status).toBe(400);
    expect((await response.text())).toContain('Try again');
    expect(response.headers.getSetCookie().some((c) => c.startsWith('__Host-session='))).toBe(false);
    expect(response.headers.getSetCookie().some((c) => c.startsWith('__Host-oauth=;') && c.includes('Max-Age=0'))).toBe(true);
    expect((await env.DB.prepare('SELECT COUNT(*) AS total FROM sessions').first()).total).toBe(sessions);
}

test('startLogin redirects to Twitch with PKCE, state, and an empty scope', async () => {
    const env = makePortalEnv();
    const { response, location, state } = await begin(env, 'twitch');
    expect(response.status).toBe(302);
    expect(location.origin + location.pathname).toBe('https://id.twitch.tv/oauth2/authorize');
    const params = location.searchParams;
    expect(params.get('client_id')).toBe('twitch-client');
    expect(params.get('redirect_uri')).toBe('https://admin.example.com/callback/twitch');
    expect(params.get('response_type')).toBe('code');
    expect(params.get('code_challenge_method')).toBe('S256');
    expect(params.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(state.length).toBeGreaterThanOrEqual(20);
    expect(params.has('scope')).toBe(true);
    expect(params.get('scope')).toBe('');
});

test('startLogin redirects to Discord with the identify scope', async () => {
    const { location } = await begin(makePortalEnv(), 'discord');
    expect(location.origin + location.pathname).toBe('https://discord.com/oauth2/authorize');
    expect(location.searchParams.get('scope')).toBe('identify');
    expect(location.searchParams.get('redirect_uri')).toBe('https://admin.example.com/callback/discord');
});

test('startLogin stores the login in a short-lived __Host- cookie that matches the challenge', async () => {
    const { setCookie, cookie, location, state } = await begin(makePortalEnv(), 'twitch');
    for (const part of ['__Host-oauth=', 'Max-Age=600', 'Path=/', 'Secure', 'HttpOnly', 'SameSite=Lax']) {
        expect(setCookie, part).toContain(part);
    }
    const saved = readSaved(cookie);
    expect(saved.provider).toBe('twitch');
    expect(saved.state).toBe(state);
    expect(saved.invite).toBe(null);
    expect(await oauth.calculatePKCECodeChallenge(saved.codeVerifier)).toBe(location.searchParams.get('code_challenge'));
});

test('each login start uses a new state and verifier', async () => {
    const env = makePortalEnv();
    const first = await begin(env, 'twitch');
    const second = await begin(env, 'twitch');
    expect(first.state).not.toBe(second.state);
    expect(first.cookie).not.toBe(second.cookie);
});

test('startLogin is a 404 for unknown or disabled providers', async () => {
    const env = makePortalEnv({ DISCORD_CLIENT_SECRET: undefined });
    for (const provider of ['discord', 'github', '__proto__']) {
        const { response } = await get(env, `/login/${provider}`);
        expect(response.status, provider).toBe(404);
    }
});

test('startLogin carries a valid invite token and drops an invalid one', async () => {
    const env = makePortalEnv();
    const token = 'A'.repeat(43);
    const valid = await begin(env, 'twitch', `?invite=${token}`);
    expect(readSaved(valid.cookie).invite).toBe(token);
    for (const bad of ['short', '//evil.test', `${token}x`]) {
        const result = await begin(env, 'twitch', `?invite=${encodeURIComponent(bad)}`);
        expect(readSaved(result.cookie).invite, bad).toBe(null);
    }
});

// Returns the value of the session cookie that a response sets, or null.
function sessionTokenFrom(response) {
    const cookie = response.headers.getSetCookie().find((c) => c.startsWith('__Host-session='));
    return cookie ? cookie.split(';')[0].split('=')[1] : null;
}

// Signs in through the whole flow. Returns the callback Response.
async function signInWith(env, provider, { invite, headers } = {}) {
    const { cookie, state } = await begin(env, provider, invite ? `?invite=${invite}` : '');
    return callback(env, provider, { state, cookie, headers });
}

test('a Twitch login for the listed first owner creates a user and a session, and sends the right requests', async () => {
    const env = makePortalEnv({ OWNER_IDS: 'twitch:11785491' });
    const { calls } = mockProviders();
    const { cookie, state, location } = await begin(env, 'twitch');
    const verifier = readSaved(cookie).codeVerifier;

    const response = await callback(env, 'twitch', { state, cookie });

    expect(response.status).toBe(303);
    expect(response.headers.get('Location')).toBe('/');

    const tokenCall = calls.find((c) => c.url === TOKEN_URLS.twitch);
    const body = new URLSearchParams(tokenCall.body);
    expect(tokenCall.method).toBe('POST');
    expect(body.get('grant_type')).toBe('authorization_code');
    expect(body.get('code')).toBe('code-123');
    expect(body.get('redirect_uri')).toBe('https://admin.example.com/callback/twitch');
    expect(body.get('code_verifier')).toBe(verifier);
    expect(body.get('client_id')).toBe('twitch-client');
    expect(body.get('client_secret')).toBe('twitch-client-secret');
    expect(await oauth.calculatePKCECodeChallenge(body.get('code_verifier'))).toBe(location.searchParams.get('code_challenge'));

    const profileCall = calls.find((c) => c.url === PROFILE_URLS.twitch);
    expect(profileCall.headers.get('Authorization')).toBe('Bearer twitch-access-token');
    expect(profileCall.headers.get('Client-Id')).toBe('twitch-client');

    const cookies = response.headers.getSetCookie();
    const sessionCookie = cookies.find((c) => c.startsWith('__Host-session='));
    for (const part of ['Max-Age=2592000', 'Path=/', 'Secure', 'HttpOnly', 'SameSite=Lax']) {
        expect(sessionCookie, part).toContain(part);
    }
    expect(cookies.some((c) => c.startsWith('__Host-oauth=;') && c.includes('Max-Age=0'))).toBe(true);

    const user = await getSessionUser(env.DB, sessionTokenFrom(response));
    expect(user.logins[0].provider).toBe('twitch');
    expect(user.logins[0].providerUserId).toBe('11785491');
    expect(user.displayName).toBe('Night');
});

test('Twitch token responses with a scope array are accepted, including a non-empty one', async () => {
    const env = makePortalEnv({ OWNER_IDS: 'twitch:11785491' });
    mockProviders({ twitch: { token: { json: { access_token: 'a', token_type: 'bearer', expires_in: 10, scope: ['user:read:email', 'openid'] } } } });
    const { cookie, state } = await begin(env, 'twitch');
    const response = await callback(env, 'twitch', { state, cookie });
    expect(response.status).toBe(303);
});

test('a Discord login works and uses the global name', async () => {
    const env = makePortalEnv({ OWNER_IDS: 'discord:555' });
    const { calls } = mockProviders();
    const { cookie, state } = await begin(env, 'discord');
    const response = await callback(env, 'discord', { state, cookie });

    expect(response.status).toBe(303);
    const body = new URLSearchParams(calls.find((c) => c.url === TOKEN_URLS.discord).body);
    expect(body.get('client_secret')).toBe('discord-client-secret');
    const user = await getSessionUser(env.DB, sessionTokenFrom(response));
    expect(user.logins[0].provider).toBe('discord');
    expect(user.displayName).toBe('Night Global');
});

test('a login that is linked signs in as that user, and updates the name and sign-in time', async () => {
    const env = makePortalEnv();
    const user = await makeUser(env.DB, 'twitch', '11785491', 'Old name');
    await env.DB.prepare("UPDATE logins SET last_login_at = '2000-01-01 00:00:00'").run();
    mockProviders({ twitch: { profile: { json: { data: [{ id: '11785491', display_name: 'Renamed' }] } } } });

    const response = await signInWith(env, 'twitch');

    expect(response.status).toBe(303);
    expect((await getSessionUser(env.DB, sessionTokenFrom(response))).id).toBe(user.id);
    const [login] = await listLogins(env.DB, user.id);
    expect(login.displayName).toBe('Renamed');
    expect(login.lastLoginAt).not.toBe('2000-01-01 00:00:00');
    expect(await count(env, 'users')).toBe(1);
});

test('a linked login signs in without an invite or OWNER_IDS', async () => {
    const env = makePortalEnv({ OWNER_IDS: '' });
    await makeUser(env.DB, 'discord', '555', 'Member');
    mockProviders();
    expect((await signInWith(env, 'discord')).status).toBe(303);
});

test('a login that carried an invite goes back to that invite page, and signs in as the linked user', async () => {
    const env = makePortalEnv();
    await createCommunity(env.DB, 'a');
    const creator = await makeUser(env.DB, 'twitch', '1', 'Creator');
    const existing = await makeUser(env.DB, 'twitch', '11785491', 'Existing');
    const { token, hash } = await insertInvite(env.DB, { role: 'editor', communityId: 'a', createdBy: creator.id });
    mockProviders();

    const response = await signInWith(env, 'twitch', { invite: token });

    expect(response.headers.get('Location')).toBe(`/invite/${token}`);
    expect((await getSessionUser(env.DB, sessionTokenFrom(response))).id).toBe(existing.id);
    // Opening the invite page does not use the invite. Pressing Accept does.
    expect(await inviteState(env.DB, hash)).toBe('unused');
});

test('a new login with a valid invite creates a user, adds the login, and accepts the invite', async () => {
    const env = makePortalEnv();
    await createCommunity(env.DB, 'a');
    const creator = await makeUser(env.DB, 'twitch', '1', 'Creator');
    const { token, hash } = await insertInvite(env.DB, { role: 'editor', communityId: 'a', createdBy: creator.id });
    mockProviders();

    const response = await signInWith(env, 'twitch', { invite: token });

    // The invite is accepted already, so the person goes home and not to the Accept form.
    expect(response.status).toBe(303);
    expect(response.headers.get('Location')).toBe('/');
    const user = await getSessionUser(env.DB, sessionTokenFrom(response));
    expect(user.displayName).toBe('Night');
    expect((await loadAccess(env.DB, user.id)).roles.get('a')).toBe('editor');
    expect((await loadAccess(env.DB, user.id)).isOwner).toBe(false);
    expect(await inviteState(env.DB, hash)).toBe('used');
});

test('the callback accepts a cross-site request, for a sign-in and for an invite sign-in', async () => {
    const env = makePortalEnv({ OWNER_IDS: 'twitch:11785491' });
    mockProviders();
    const normal = await signInWith(env, 'twitch', { headers: FROM_PROVIDER });
    expect(normal.status).toBe(303);
    expect(normal.headers.getSetCookie().some((line) => line.startsWith('__Host-session='))).toBe(true);

    await createCommunity(env.DB, 'a');
    const creator = await makeUser(env.DB, 'twitch', '1', 'Creator');
    const { token } = await insertInvite(env.DB, { role: 'editor', communityId: 'a', createdBy: creator.id });
    mockProviders({ twitch: { profile: { json: { data: [{ id: '555', display_name: 'Newcomer' }] } } } });
    const invited = await signInWith(env, 'twitch', { invite: token, headers: FROM_PROVIDER });
    expect(invited.status).toBe(303);
    expect((await loadAccess(env.DB, (await getSessionUser(env.DB, sessionTokenFrom(invited))).id)).roles.get('a')).toBe('editor');
});

test('a new login with an owner invite creates an owner', async () => {
    const env = makePortalEnv();
    const creator = await makeUser(env.DB, 'twitch', '1', 'Creator', { owner: true });
    const { token } = await insertInvite(env.DB, { role: 'owner', communityId: null, createdBy: creator.id });
    mockProviders();
    const response = await signInWith(env, 'twitch', { invite: token });
    const user = await getSessionUser(env.DB, sessionTokenFrom(response));
    expect((await loadAccess(env.DB, user.id)).isOwner).toBe(true);
});

test('a new login is refused without an invite, and nothing is created', async () => {
    const env = makePortalEnv({ OWNER_IDS: '' });
    mockProviders();
    const response = await signInWith(env, 'twitch');
    const body = await response.text();

    expect(response.status).toBe(403);
    expect(body).toContain('You need an invite');
    expect(body).toContain('add this login from your account page');
    expect(sessionTokenFrom(response)).toBe(null);
    expect(response.headers.getSetCookie().some((c) => c.startsWith('__Host-oauth=;') && c.includes('Max-Age=0'))).toBe(true);
    for (const table of ['users', 'logins', 'sessions']) {
        expect(await count(env, table), table).toBe(0);
    }
});

test('a new login is refused with an invite that is used, expired, revoked, or wrong, and nothing is created', async () => {
    const env = makePortalEnv();
    await createCommunity(env.DB, 'a');
    const creator = await makeUser(env.DB, 'twitch', '1', 'Creator');
    const used = await insertInvite(env.DB, { role: 'editor', communityId: 'a', createdBy: creator.id });
    await env.DB.prepare("UPDATE invites SET used_at = datetime('now'), used_by = ? WHERE token_hash = ?").bind(creator.id, used.hash).run();
    const expired = await insertInvite(env.DB, { role: 'editor', communityId: 'a', createdBy: creator.id });
    await env.DB.prepare("UPDATE invites SET expires_at = datetime('now', '-1 second') WHERE token_hash = ?").bind(expired.hash).run();
    const revoked = await insertInvite(env.DB, { role: 'editor', communityId: 'a', createdBy: creator.id });
    await env.DB.prepare('DELETE FROM invites WHERE token_hash = ?').bind(revoked.hash).run();
    mockProviders();

    for (const token of [used.token, expired.token, revoked.token, 'C'.repeat(43)]) {
        const response = await signInWith(env, 'twitch', { invite: token });
        expect(response.status, token).toBe(403);
        expect(sessionTokenFrom(response)).toBe(null);
    }
    expect(await count(env, 'users')).toBe(1);
    expect(await count(env, 'logins')).toBe(1);
});

test('the first sign-in of a login listed in OWNER_IDS creates an owner', async () => {
    const env = makePortalEnv({ OWNER_IDS: 'discord:1, twitch:11785491' });
    mockProviders();
    const response = await signInWith(env, 'twitch');
    const user = await getSessionUser(env.DB, sessionTokenFrom(response));
    expect((await loadAccess(env.DB, user.id)).isOwner).toBe(true);
});

test('a listed login still becomes the first owner when its invite is not valid', async () => {
    const env = makePortalEnv({ OWNER_IDS: 'twitch:11785491' });
    mockProviders();
    const response = await signInWith(env, 'twitch', { invite: 'D'.repeat(43) });
    expect(response.status).toBe(303);
    const user = await getSessionUser(env.DB, sessionTokenFrom(response));
    expect((await loadAccess(env.DB, user.id)).isOwner).toBe(true);
});

test('OWNER_IDS is ignored once any owner exists', async () => {
    const env = makePortalEnv({ OWNER_IDS: 'twitch:11785491' });
    await makeUser(env.DB, 'discord', '1', 'Existing owner', { owner: true });
    mockProviders();
    const response = await signInWith(env, 'twitch');
    expect(response.status).toBe(403);
    expect(await count(env, 'users')).toBe(1);
    expect(await findLogin(env.DB, 'twitch', '11785491')).toBe(null);
});

test('a removed owner who is listed in OWNER_IDS does not become an owner again', async () => {
    const env = makePortalEnv({ OWNER_IDS: 'twitch:11785491' });
    await createCommunity(env.DB, 'a');
    await makeUser(env.DB, 'discord', '1', 'Other owner', { owner: true });
    const removed = await makeUser(env.DB, 'twitch', '11785491', 'Removed', { owner: true });
    await env.DB.prepare("INSERT INTO community_roles VALUES ('a', ?, 'editor')").bind(removed.id).run();
    await removeOwner(env.DB, removed.id);
    mockProviders();

    const response = await signInWith(env, 'twitch');

    expect(response.status).toBe(303);
    const user = await getSessionUser(env.DB, sessionTokenFrom(response));
    expect(user.id).toBe(removed.id);
    const access = await loadAccess(env.DB, user.id);
    expect(access.isOwner).toBe(false);
    expect(access.roles.get('a')).toBe('editor');
});

test('a removed owner with no community role is refused when they sign in again', async () => {
    const env = makePortalEnv({ OWNER_IDS: 'twitch:11785491' });
    await makeUser(env.DB, 'discord', '1', 'Other owner', { owner: true });
    const removed = await makeUser(env.DB, 'twitch', '11785491', 'Removed', { owner: true });
    await removeOwner(env.DB, removed.id);
    mockProviders();

    const response = await signInWith(env, 'twitch');

    expect(response.status).toBe(403);
    expect(sessionTokenFrom(response)).toBe(null);
    expect(await count(env, 'users')).toBe(1);
});

test('a login that was unlinked is refused when someone signs in with it', async () => {
    const env = makePortalEnv();
    const user = await makeUser(env.DB, 'discord', '555', 'Member');
    await addLoginRow(env.DB, user.id, 'twitch', '11785491', 'Member T');
    expect(await removeLogin(env.DB, user.id, 'twitch', '11785491')).toBe(true);
    mockProviders();

    const response = await signInWith(env, 'twitch');

    expect(response.status).toBe(403);
    expect(sessionTokenFrom(response)).toBe(null);
    expect(await findLogin(env.DB, 'twitch', '11785491')).toBe(null);
});

test('a login that is not listed in OWNER_IDS is refused', async () => {
    const env = makePortalEnv({ OWNER_IDS: 'twitch:999' });
    mockProviders();
    const response = await signInWith(env, 'twitch');
    expect(response.status).toBe(403);
    expect(await count(env, 'users')).toBe(0);
});

test('a successful login deletes expired sessions', async () => {
    const env = makePortalEnv();
    mockProviders();
    const old = await makeUser(env.DB, 'twitch', '50', 'Old');
    await makeUser(env.DB, 'twitch', '11785491', 'Night');
    const oldToken = await createSession(env.DB, old.id);
    await env.DB.prepare("UPDATE sessions SET expires_at = datetime('now', '-1 day')").run();
    const { cookie, state } = await begin(env, 'twitch');
    await callback(env, 'twitch', { state, cookie });
    expect(await getSessionUser(env.DB, oldToken)).toBe(null);
    expect(await count(env, 'sessions')).toBe(1);
});

// Adding a login to an account.

async function beginLink(env, provider, sessionCookie) {
    const { response } = await get(env, `/account/link/${provider}`, { cookie: sessionCookie, headers: FROM_PORTAL });
    const location = response.headers.get('Location');
    const oauthCookie = response.headers.getSetCookie()[0]?.split(';')[0];
    return { response, oauthCookie, state: location ? new URL(location).searchParams.get('state') : null };
}

test('starting a link with an unknown provider is a 404', async () => {
    const env = makePortalEnv();
    const { cookie } = await signIn(env, {});
    const { response } = await get(env, '/account/link/github', { cookie, headers: FROM_PORTAL });
    expect(response.status).toBe(404);
});

test('starting a link needs a signed-in user', async () => {
    const env = makePortalEnv();
    const { response } = await get(env, '/account/link/twitch');
    expect(response.status).toBe(303);
    expect(response.headers.get('Location')).toBe('/');
    expect(response.headers.getSetCookie().length).toBe(0);
});

test.each([
    ['no Sec-Fetch-Site header', {}],
    ['another site', { 'Sec-Fetch-Site': 'cross-site' }],
    ['a sibling site', { 'Sec-Fetch-Site': 'same-site' }],
    ['an address typed in the browser', { 'Sec-Fetch-Site': 'none' }],
    ['a portal Referer without Sec-Fetch-Site', { Referer: `${ADMIN_ORIGIN}/account` }],
])('starting a link is refused for %s, with an error on the account page', async (_name, headers) => {
    const env = makePortalEnv();
    const { cookie } = await signIn(env, { provider: 'discord' });
    const { response } = await get(env, '/account/link/twitch', { cookie, headers });
    expect(response.status).toBe(303);
    expect(response.headers.getSetCookie().some((line) => line.startsWith('__Host-oauth='))).toBe(false);
    await expectErrorRedirect(env, cookie, { response }, '/account', 'Use the buttons on this page to add a login.');
});

test('the sign-in start and the invite sign-in start work without Sec-Fetch-Site', async () => {
    const env = makePortalEnv();
    const { response } = await get(env, '/login/twitch');
    expect(response.status).toBe(302);
    expect(response.headers.get('Location').startsWith('https://id.twitch.tv/oauth2/authorize')).toBe(true);
    expect(response.headers.getSetCookie().some((line) => line.startsWith('__Host-oauth='))).toBe(true);

    const invite = await get(env, `/login/discord?invite=${'a'.repeat(43)}`);
    expect(invite.response.status).toBe(302);
    expect(invite.response.headers.get('Location').startsWith('https://discord.com/')).toBe(true);
    expect(invite.response.headers.getSetCookie().some((line) => line.startsWith('__Host-oauth='))).toBe(true);
});

test('starting a link stores the user in the login cookie and goes to the provider', async () => {
    const env = makePortalEnv();
    const { user, cookie } = await signIn(env, { provider: 'discord' });
    const { response, oauthCookie } = await beginLink(env, 'twitch', cookie);
    expect(response.status).toBe(302);
    expect(response.headers.get('Location').startsWith('https://id.twitch.tv/oauth2/authorize')).toBe(true);
    const saved = readSaved(oauthCookie);
    expect(saved.link).toBe(user.id);
    expect(saved.invite).toBe(null);
});

test('a normal login start stores no link user and sends no extra authorize parameters', async () => {
    for (const provider of ['twitch', 'discord']) {
        const { cookie, location } = await begin(makePortalEnv(), provider);
        expect(readSaved(cookie).link, provider).toBe(null);
        expect(location.searchParams.has('force_verify'), provider).toBe(false);
        expect(location.searchParams.has('prompt'), provider).toBe(false);
    }
});

test('starting a link makes the provider ask the person again', async () => {
    const env = makePortalEnv();
    const { cookie } = await signIn(env, { provider: 'discord' });
    const twitch = await get(env, '/account/link/twitch', { cookie, headers: FROM_PORTAL });
    expect(new URL(twitch.response.headers.get('Location')).searchParams.get('force_verify')).toBe('true');

    const other = await signIn(env, { provider: 'twitch' });
    const discord = await get(env, '/account/link/discord', { cookie: other.cookie, headers: FROM_PORTAL });
    expect(new URL(discord.response.headers.get('Location')).searchParams.get('prompt')).toBe('consent');
});

test('a link flow adds the login to the signed-in user, without a new session', async () => {
    const env = makePortalEnv();
    mockProviders();
    const { user, cookie: sessionCookie } = await signIn(env, { provider: 'discord', name: 'On Discord' });
    const { oauthCookie, state } = await beginLink(env, 'twitch', sessionCookie);

    const response = await callback(env, 'twitch', { state, cookie: `${oauthCookie}; ${sessionCookie}` });

    expect(response.status).toBe(303);
    expect(response.headers.get('Location')).toBe('/account');
    expect(sessionTokenFrom(response)).toBe(null);
    expect((await listLogins(env.DB, user.id)).map((login) => [login.provider, login.providerUserId])).toEqual([
        ['discord', user.providerUserId],
        ['twitch', '11785491'],
    ]);
    expect(await count(env, 'users')).toBe(1);
});

test('a link flow refuses a login that belongs to another user', async () => {
    const env = makePortalEnv();
    mockProviders();
    const other = await makeUser(env.DB, 'twitch', '11785491', 'Other');
    const { user, cookie: sessionCookie } = await signIn(env, { provider: 'discord' });
    const { oauthCookie, state } = await beginLink(env, 'twitch', sessionCookie);

    const response = await callback(env, 'twitch', { state, cookie: `${oauthCookie}; ${sessionCookie}` });

    await expectErrorRedirect(env, sessionCookie, { response }, '/account', 'That Twitch login already belongs to another account. It cannot be added here.');
    expect((await findLogin(env.DB, 'twitch', '11785491'))).toEqual({ userId: other.id });
    expect((await listLogins(env.DB, user.id)).length).toBe(1);
});

test('a link flow for a login the user already has changes nothing but the name', async () => {
    const env = makePortalEnv();
    mockProviders();
    const { user, cookie: sessionCookie } = await signIn(env, { provider: 'twitch', name: 'Old' });
    await env.DB.prepare("UPDATE logins SET provider_user_id = '11785491'").run();
    const { oauthCookie, state } = await beginLink(env, 'twitch', sessionCookie);

    const response = await callback(env, 'twitch', { state, cookie: `${oauthCookie}; ${sessionCookie}` });

    expect(response.status).toBe(303);
    const logins = await listLogins(env.DB, user.id);
    expect(logins.length).toBe(1);
    expect(logins[0].displayName).toBe('Night');
});

test('a link flow fails if the session ended or belongs to someone else', async () => {
    const env = makePortalEnv();
    mockProviders();
    errorCalls();
    const first = await signIn(env, { provider: 'discord' });
    const second = await signIn(env, { provider: 'discord' });
    const attempts = [
        // Signed out in the meantime.
        { link: first.cookie, send: '' },
        // Another user is signed in at the callback.
        { link: first.cookie, send: second.cookie },
    ];
    for (const { link, send } of attempts) {
        const { oauthCookie, state } = await beginLink(env, 'twitch', link);
        const cookie = send === '' ? oauthCookie : `${oauthCookie}; ${send}`;
        await assertSignInFailed(await callback(env, 'twitch', { state, cookie }), env, { sessions: 2 });
    }
    expect(await count(env, 'logins')).toBe(2);
});

test('the link flow does not let a normal login cookie add a login', async () => {
    const env = makePortalEnv();
    mockProviders();
    const owner = await signIn(env, { provider: 'discord' });
    const { cookie, state } = await begin(env, 'twitch');
    // A normal flow (link is null) while signed in: the login is not linked, so it is refused.
    const response = await callback(env, 'twitch', { state, cookie: `${cookie}; ${owner.cookie}` });
    expect(response.status).toBe(403);
    expect((await listLogins(env.DB, owner.user.id)).length).toBe(1);
});

test('a state mismatch fails and sends no request to the provider', async () => {
    const env = makePortalEnv();
    const { calls } = mockProviders();
    errorCalls();
    const { cookie } = await begin(env, 'twitch');
    const response = await callback(env, 'twitch', { state: 'not-the-state', cookie });
    await assertSignInFailed(response, env);
    expect(calls.length).toBe(0);
});

test('a missing state fails', async () => {
    const env = makePortalEnv();
    mockProviders();
    errorCalls();
    const { cookie } = await begin(env, 'twitch');
    await assertSignInFailed(await callback(env, 'twitch', { cookie }), env);
});

test('an error response from the provider fails, and the log has no secret or code', async () => {
    const env = makePortalEnv();
    const { calls } = mockProviders();
    const errors = errorCalls();
    const { cookie, state } = await begin(env, 'twitch');
    const response = await callbackAt(
        env,
        `/callback/twitch?error=access_denied&error_description=The+user+denied&code=the-auth-code&state=${state}`,
        cookie
    );
    await assertSignInFailed(response, env);
    expect(calls.length).toBe(0);
    expect(errors.mock.calls.length).toBe(1);
    const logged = JSON.stringify(errors.mock.calls[0]);
    expect(logged).not.toContain('twitch-client-secret');
    expect(logged).not.toContain('the-auth-code');
});

test('a missing, broken, or wrong-provider login cookie fails', async () => {
    const env = makePortalEnv();
    mockProviders();
    errorCalls();
    const twitch = await begin(env, 'twitch');
    const discord = await begin(env, 'discord');
    const attempts = [
        { state: twitch.state, cookie: undefined },
        { state: twitch.state, cookie: '__Host-oauth=garbage' },
        { state: twitch.state, cookie: '__Host-oauth=' },
        { state: twitch.state, cookie: discord.cookie },
    ];
    for (const attempt of attempts) {
        await assertSignInFailed(await callback(env, 'twitch', attempt), env);
    }
});

test('a login cookie with the wrong shape fails', async () => {
    const env = makePortalEnv();
    mockProviders();
    errorCalls();
    const { state } = await begin(env, 'twitch');
    const shapes = [
        { provider: 'twitch', state, codeVerifier: '', invite: null },
        { provider: 'twitch', state, codeVerifier: 'v', invite: '//evil.test' },
        { provider: 'twitch', state: 5, codeVerifier: 'v', invite: null },
        null,
        'text',
    ];
    for (const shape of shapes) {
        const cookie = `__Host-oauth=${encodeURIComponent(JSON.stringify(shape))}`;
        await assertSignInFailed(await callback(env, 'twitch', { state, cookie }), env);
    }
});

test('an error from the token endpoint fails', async () => {
    const env = makePortalEnv();
    mockProviders({ twitch: { token: { status: 400, json: { error: 'invalid_grant', error_description: 'bad code' } } } });
    errorCalls();
    const { cookie, state } = await begin(env, 'twitch');
    await assertSignInFailed(await callback(env, 'twitch', { state, cookie }), env);
});

test('a failing user-info request fails the login', async () => {
    const env = makePortalEnv();
    mockProviders({ twitch: { profile: { status: 500, json: { message: 'oops' } } } });
    errorCalls();
    const { cookie, state } = await begin(env, 'twitch');
    await assertSignInFailed(await callback(env, 'twitch', { state, cookie }), env);
    expect((await env.DB.prepare('SELECT COUNT(*) AS total FROM users').first()).total).toBe(0);
});

test('an unusable user-info answer fails the login', async () => {
    const env = makePortalEnv();
    mockProviders({ discord: { profile: { json: { id: 'not-a-number', username: 'x' } } } });
    errorCalls();
    const { cookie, state } = await begin(env, 'discord');
    await assertSignInFailed(await callback(env, 'discord', { state, cookie }), env);
});

test('a provider server error on the token request fails the login', async () => {
    const env = makePortalEnv();
    mockProviders({ discord: { token: { status: 500, json: { message: 'oops' } } } });
    const errors = errorCalls();
    const { cookie, state } = await begin(env, 'discord');
    await assertSignInFailed(await callback(env, 'discord', { state, cookie, code: 'discord-test-code' }), env);
    const failed = errors.mock.calls.filter(([first]) => first === 'Login failed');
    expect(failed.length).toBe(1);
    expect(failed[0][1].provider).toBe('discord');
    expect(typeof failed[0][1].cause.message).toBe('string');
    const logged = JSON.stringify(errors.mock.calls);
    for (const secret of ['discord-test-code', 'discord-access-token', 'discord-client-secret', 'oops']) {
        expect(logged, secret).not.toContain(secret);
    }
});

test('an unexpected failure after the code exchange gives the 500 page, not the sign-in failed page', async () => {
    const env = makePortalEnv();
    mockProviders();
    const errors = errorCalls();
    const { cookie, state } = await begin(env, 'twitch');
    // The database fails when the login is looked up.
    const realDb = env.DB;
    let dbFailed = false;
    env.DB = {
        prepare(sql) {
            if (sql.includes('FROM logins')) {
                dbFailed = true;
                throw new Error('db down');
            }
            return realDb.prepare(sql);
        },
    };

    const response = await callback(env, 'twitch', { state, cookie });

    expect(response.status).toBe(500);
    const body = await response.text();
    expect(body).not.toContain('Sign-in failed');
    expect(body).toContain('Something went wrong');
    expect(response.headers.getSetCookie().some((c) => c.startsWith('__Host-session='))).toBe(false);
    expect(response.headers.getSetCookie().some((c) => c.startsWith('__Host-oauth=;') && c.includes('Max-Age=0'))).toBe(true);
    expect(dbFailed).toBe(true);
    expect(errors.mock.calls.some(([, second]) => second?.message === 'db down')).toBe(true);
    expect(errors.mock.calls.some(([first]) => first === 'Login failed')).toBe(false);
});

test('the callback is a 404 for unknown providers', async () => {
    const env = makePortalEnv();
    const { response } = await get(env, '/callback/github?code=x&state=y');
    expect(response.status).toBe(404);
});

test('logout deletes the session and clears the cookie', async () => {
    const env = makePortalEnv();
    const { cookie, token } = await signIn(env, {});

    const { response } = await post(env, '/logout', { cookie });

    expect(response.status).toBe(303);
    expect(response.headers.get('Location')).toBe('/');
    expect(response.headers.getSetCookie().some((c) => c.startsWith('__Host-session=;') && c.includes('Max-Age=0'))).toBe(true);
    expect(await getSessionUser(env.DB, token)).toBe(null);
    expect(await count(env, 'sessions')).toBe(0);
});

test('signing in, adding a login, and signing out each show a message on the next page', async () => {
    const env = makePortalEnv({ OWNER_IDS: 'twitch:11785491' });
    mockProviders();
    const signedIn = await signInWith(env, 'twitch');
    const sessionCookie = `__Host-session=${sessionTokenFrom(signedIn)}`;
    const home = await get(env, '/', { cookie: withFlashCookie(sessionCookie, signedIn) });
    expect(home.body).toContain(flashHtml('success', 'Signed in.'));

    const { oauthCookie, state } = await beginLink(env, 'discord', sessionCookie);
    const linked = await callback(env, 'discord', { state, cookie: `${oauthCookie}; ${sessionCookie}` });
    const account = await get(env, '/account', { cookie: withFlashCookie(sessionCookie, linked) });
    expect(account.body).toContain(flashHtml('success', 'Discord login added.'));

    const loggedOut = await post(env, '/logout', { cookie: sessionCookie });
    const after = await get(env, '/', { cookie: withFlashCookie('', loggedOut.response) });
    expect(after.body).toContain(flashHtml('success', 'Signed out.'));
});

test('a failed sign-in is a 400 with an error flash and no flash cookie', async () => {
    const env = makePortalEnv();
    mockProviders();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const response = await callbackAt(env, '/callback/twitch?code=x&state=y', undefined);
    expect(response.status).toBe(400);
    expect(await response.text()).toContain(flashHtml('error', 'We could not sign you in.'));
    expect(withFlashCookie('', response)).toBe('');
});

// Connecting the site's Twitch account for clips.

const CLIP_PATH = '/clip-account';
const CLIP_TOKEN = { access_token: 'clip-access-token', token_type: 'bearer', expires_in: 3600, refresh_token: 'clip-refresh-token', scope: ['clips:edit'] };

// A system owner.
async function clipSetup() {
    const env = makePortalEnv();
    const owner = await signIn(env, { provider: 'discord', name: 'Olly', owner: true });
    return { env, owner };
}

// Answers the revoke requests of Twitch. Returns the tokens that were revoked, in order.
function mockRevokes(options = {}) {
    const calls = [];
    network.use(twitchRevokeHandler(options, calls));
    return { tokens: () => calls.map((call) => new URLSearchParams(call.body).get('token')) };
}

async function beginClip(env, sessionCookie) {
    const { response } = await get(env, `${CLIP_PATH}/connect`, { cookie: sessionCookie, headers: FROM_PORTAL });
    const location = new URL(response.headers.get('Location'));
    return { response, location, oauthCookie: response.headers.getSetCookie()[0].split(';')[0], state: location.searchParams.get('state') };
}

// Runs the whole flow up to the callback. Returns the callback Response.
async function connectClip(env, sessionCookie, { token = CLIP_TOKEN, send = sessionCookie } = {}) {
    mockProviders({ twitch: { token: { json: token } } });
    const { oauthCookie, state } = await beginClip(env, sessionCookie);
    return callback(env, 'twitch', { state, cookie: `${oauthCookie}; ${send}` });
}

test('starting a clip connect asks Twitch for clips:edit, shows the approval page, and keeps PKCE and state', async () => {
    const { env, owner } = await clipSetup();
    const { response, location, oauthCookie, state } = await beginClip(env, owner.cookie);
    expect(response.status).toBe(302);
    expect(location.origin + location.pathname).toBe('https://id.twitch.tv/oauth2/authorize');
    expect(location.searchParams.get('scope')).toBe('clips:edit');
    expect(location.searchParams.get('force_verify')).toBe('true');
    expect(location.searchParams.get('redirect_uri')).toBe('https://admin.example.com/callback/twitch');
    expect(location.searchParams.get('code_challenge_method')).toBe('S256');
    const saved = readSaved(oauthCookie);
    expect(saved).toMatchObject({ provider: 'twitch', state, invite: null, link: null });
    expect(saved.clip).toEqual({ userId: owner.user.id, fromLink: false });
    expect(await oauth.calculatePKCECodeChallenge(saved.codeVerifier)).toBe(location.searchParams.get('code_challenge'));
});

test('a clip connect saves the account and its tokens, and does not add a login or a session', async () => {
    const { env, owner } = await clipSetup();
    const response = await connectClip(env, owner.cookie);

    expect(response.status).toBe(303);
    expect(response.headers.get('Location')).toBe(CLIP_PATH);
    expect(sessionTokenFrom(response)).toBe(null);
    expect(response.headers.getSetCookie().some((c) => c.startsWith('__Host-oauth=;') && c.includes('Max-Age=0'))).toBe(true);
    const page = await get(env, CLIP_PATH, { cookie: withFlashCookie(owner.cookie, response) });
    expect(page.body).toContain(flashHtml('success', 'Connected as Night.'));
    expect(await getClipAccount(env.DB)).toEqual({ twitchUserId: '11785491', displayName: 'Night', broken: false });
    expect(await getClipAccessToken(env)).toMatchObject({ accessToken: 'clip-access-token' });
    expect(await findLogin(env.DB, 'twitch', '11785491')).toBe(null);
    expect(await count(env, 'sessions')).toBe(1);
});

test.each([
    ['an empty scope', { ...CLIP_TOKEN, scope: [] }],
    ['another scope', { ...CLIP_TOKEN, scope: ['user:read:email'] }],
])('a clip connect is refused with %s, and the new tokens are revoked', async (name, token) => {
    const { env, owner } = await clipSetup();
    const revokes = mockRevokes();
    const response = await connectClip(env, owner.cookie, { token });
    await expectErrorRedirect(env, owner.cookie, { response }, CLIP_PATH, 'Twitch did not give permission to make clips. Try again.');
    expect(await getClipAccount(env.DB)).toBe(null);
    expect(await findLogin(env.DB, 'twitch', '11785491')).toBe(null);
    expect(revokes.tokens()).toEqual(['clip-access-token', 'clip-refresh-token']);
});

test.each([
    ['no refresh token', { ...CLIP_TOKEN, refresh_token: undefined }, ['clip-access-token']],
    ['no expires_in', { ...CLIP_TOKEN, expires_in: undefined }, ['clip-access-token', 'clip-refresh-token']],
])('a clip connect with %s is refused as unusable, logged, and the new tokens are revoked', async (name, token, revoked) => {
    const { env, owner } = await clipSetup();
    const revokes = mockRevokes();
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const response = await connectClip(env, owner.cookie, { token });
    await expectErrorRedirect(env, owner.cookie, { response }, CLIP_PATH, 'Twitch sent an answer that could not be used, so the account was not connected. Try again.');
    expect(await getClipAccount(env.DB)).toBe(null);
    expect(errors).toHaveBeenCalledWith('Clip token answer not usable', expect.objectContaining({ name: 'Error' }));
    expect(revokes.tokens()).toEqual(revoked);
});

test('a clip connect is refused when an account was connected meanwhile, and the new tokens are revoked', async () => {
    const { env, owner } = await clipSetup();
    mockProviders({ twitch: { token: { json: { ...CLIP_TOKEN, access_token: 'second-access-token' } } } });
    const revokes = mockRevokes();
    const started = await beginClip(env, owner.cookie);
    await saveClipAccount(env, {
        twitchUserId: '77', displayName: 'First', accessToken: 'first-access-token', refreshToken: 'first-refresh-token', expiresAt: Date.now() + 3600 * 1000,
    });
    const response = await callback(env, 'twitch', { state: started.state, cookie: `${started.oauthCookie}; ${owner.cookie}` });
    await expectErrorRedirect(env, owner.cookie, { response }, CLIP_PATH, 'A Twitch account is already connected. Remove it first.');
    expect((await getClipAccount(env.DB)).twitchUserId).toBe('77');
    expect((await getClipAccessToken(env)).accessToken).toBe('first-access-token');
    expect(revokes.tokens()).toEqual(['second-access-token', 'clip-refresh-token']);
});

test('a clip connect that fails to save revokes the new tokens, logs it, and shows an error on the Clips account page', async () => {
    const { env, owner } = await clipSetup();
    const revokes = mockRevokes();
    const errors = errorCalls();
    mockProviders({ twitch: { token: { json: CLIP_TOKEN } } });
    const { oauthCookie, state } = await beginClip(env, owner.cookie);
    const response = await callback({ ...env, TOKEN_ENCRYPTION_KEY: 'not a key' }, 'twitch', { state, cookie: `${oauthCookie}; ${owner.cookie}` });
    await expectErrorRedirect(env, owner.cookie, { response }, CLIP_PATH, 'The Twitch account was not connected, because of an error. Try again.');
    expect(revokes.tokens()).toEqual(['clip-access-token', 'clip-refresh-token']);
    expect(await getClipAccount(env.DB)).toBe(null);
    expect(errors.mock.calls.some((call) => call[0] === 'Clip account save failed')).toBe(true);
});

test('a clip connect whose profile request fails revokes the new tokens', async () => {
    const { env, owner } = await clipSetup();
    const revokes = mockRevokes();
    errorCalls();
    mockProviders({ twitch: { token: { json: CLIP_TOKEN }, profile: { status: 500, json: {} } } });
    const { oauthCookie, state } = await beginClip(env, owner.cookie);
    const response = await callback(env, 'twitch', { state, cookie: `${oauthCookie}; ${owner.cookie}` });
    await expectErrorRedirect(env, owner.cookie, { response }, CLIP_PATH, 'Twitch did not connect the account.');
    expect(revokes.tokens()).toEqual(['clip-access-token', 'clip-refresh-token']);
});

const NO_LONGER = 'The Twitch account was not connected. Your access changed while you were at Twitch.';

// Something changes while the person is at Twitch. `change(env)` runs after the start.
test.each([
    ['the user is no longer a system owner', (env) => env.DB.prepare('UPDATE users SET is_owner = 0').run(), '/'],
    ['the user was deleted', (env) => env.DB.prepare('DELETE FROM users').run(), '/'],
    // The access check comes first, so a person who lost access is not sent to the Clips account page.
    ['the user is no longer a system owner and Twitch gave no clip permission', (env) => env.DB.prepare('UPDATE users SET is_owner = 0').run(), '/', { ...CLIP_TOKEN, scope: [] }],
])('a clip connect is refused when %s, and the new tokens are revoked', async (name, change, location, token = CLIP_TOKEN) => {
    const { env, owner } = await clipSetup();
    mockProviders({ twitch: { token: { json: token } } });
    const revokes = mockRevokes();
    const started = await beginClip(env, owner.cookie);
    await change(env);
    const response = await callback(env, 'twitch', { state: started.state, cookie: `${started.oauthCookie}; ${owner.cookie}` });
    await expectErrorRedirect(env, owner.cookie, { response }, location, NO_LONGER);
    expect(await count(env, 'clip_account')).toBe(0);
    expect(revokes.tokens()).toEqual(['clip-access-token', 'clip-refresh-token']);
});

test('a clip connect is refused when another user, or nobody, is signed in at the callback', async () => {
    const { env, owner } = await clipSetup();
    const revokes = mockRevokes();
    const other = await signIn(env, { provider: 'discord', owner: true });
    const byOther = await connectClip(env, owner.cookie, { send: other.cookie });
    await expectErrorRedirect(env, other.cookie, { response: byOther }, CLIP_PATH, NO_LONGER);
    const byAdmin = await signIn(env, { provider: 'discord' });
    const asNonOwner = await connectClip(env, owner.cookie, { send: byAdmin.cookie });
    await expectErrorRedirect(env, byAdmin.cookie, { response: asNonOwner }, '/', NO_LONGER);
    const signedOut = await connectClip(env, owner.cookie, { send: '' });
    expect(signedOut.status).toBe(303);
    expect(signedOut.headers.get('Location')).toBe('/');
    expect(await count(env, 'clip_account')).toBe(0);
    expect(revokes.tokens()).toEqual(Array(3).fill(['clip-access-token', 'clip-refresh-token']).flat());
});

// A connect link: the person has no session, so the flow ends on the home page.

// Opens a link made by `owner`. Returns what the browser keeps, like beginClip().
async function beginClipFromLink(env, owner) {
    const token = await createClipConnectLink(env.DB, owner.user.id);
    const { response } = await get(env, `/clip-connect/${token}`);
    const location = new URL(response.headers.get('Location'));
    return { response, oauthCookie: response.headers.getSetCookie()[0].split(';')[0], state: location.searchParams.get('state') };
}

test('a clip connect from a link saves the account with no session, and goes to the home page', async () => {
    const { env, owner } = await clipSetup();
    mockProviders({ twitch: { token: { json: CLIP_TOKEN } } });
    const { oauthCookie, state } = await beginClipFromLink(env, owner);
    const response = await callback(env, 'twitch', { state, cookie: oauthCookie });
    expect(response.status).toBe(303);
    expect(response.headers.get('Location')).toBe('/');
    expect(sessionTokenFrom(response)).toBe(null);
    const home = await get(env, '/', { cookie: withFlashCookie('', response) });
    expect(home.body).toContain(flashHtml('success', 'Connected as Night.'));
    expect(await getClipAccount(env.DB)).toEqual({ twitchUserId: '11785491', displayName: 'Night', broken: false });
    expect(await findLogin(env.DB, 'twitch', '11785491')).toBe(null);
    expect(await count(env, 'sessions')).toBe(1);
});

test('a clip connect from a link is refused when the user is no longer an owner, and the new tokens are revoked', async () => {
    const { env, owner } = await clipSetup();
    mockProviders({ twitch: { token: { json: CLIP_TOKEN } } });
    const revokes = mockRevokes();
    const { oauthCookie, state } = await beginClipFromLink(env, owner);
    await env.DB.prepare('UPDATE users SET is_owner = 0').run();
    const response = await callback(env, 'twitch', { state, cookie: oauthCookie });
    await expectErrorRedirect(env, '', { response }, '/', NO_LONGER);
    expect(await count(env, 'clip_account')).toBe(0);
    expect(revokes.tokens()).toEqual(['clip-access-token', 'clip-refresh-token']);
});

test('a clip connect from a link is refused when the user was deleted (which deletes the link), and the new tokens are revoked', async () => {
    const { env, owner } = await clipSetup();
    mockProviders({ twitch: { token: { json: CLIP_TOKEN } } });
    const revokes = mockRevokes();
    const { oauthCookie, state } = await beginClipFromLink(env, owner);
    await env.DB.prepare('DELETE FROM users').run();
    const response = await callback(env, 'twitch', { state, cookie: oauthCookie });
    await expectErrorRedirect(env, '', { response }, '/', 'The Twitch account was not connected. The connect link has expired or was used.');
    expect(await count(env, 'clip_account')).toBe(0);
    expect(revokes.tokens()).toEqual(['clip-access-token', 'clip-refresh-token']);
});

test('a clip connect from a link goes to the home page for every error, and revokes the new tokens', async () => {
    const { env, owner } = await clipSetup();
    const revokes = mockRevokes();
    errorCalls();

    mockProviders({ twitch: { token: { json: { ...CLIP_TOKEN, scope: [] } } } });
    let started = await beginClipFromLink(env, owner);
    let response = await callback(env, 'twitch', { state: started.state, cookie: started.oauthCookie });
    await expectErrorRedirect(env, '', { response }, '/', 'Twitch did not give permission to make clips. Try again.');

    mockProviders({ twitch: { token: { json: CLIP_TOKEN } } });
    started = await beginClipFromLink(env, owner);
    response = await callback({ ...env, TOKEN_ENCRYPTION_KEY: 'not a key' }, 'twitch', { state: started.state, cookie: started.oauthCookie });
    await expectErrorRedirect(env, '', { response }, '/', 'The Twitch account was not connected, because of an error. Try again.');

    mockProviders({ twitch: { token: { json: CLIP_TOKEN }, profile: { status: 500, json: {} } } });
    started = await beginClipFromLink(env, owner);
    response = await callback(env, 'twitch', { state: started.state, cookie: started.oauthCookie });
    await expectErrorRedirect(env, '', { response }, '/', 'Twitch did not connect the account.');

    mockProviders({ twitch: { token: { json: CLIP_TOKEN } } });
    started = await beginClipFromLink(env, owner);
    const cancelled = await callbackAt(
        env,
        `/callback/twitch?error=access_denied&code=the-auth-code&state=${started.state}`,
        started.oauthCookie
    );
    await expectErrorRedirect(env, '', { response: cancelled }, '/', 'Twitch did not connect the account.');

    expect(await count(env, 'clip_account')).toBe(0);
    expect(revokes.tokens().length).toBeGreaterThan(0);
});

test('a clip connect from a link is refused when an account was connected meanwhile (which deletes the link), and the new tokens are revoked', async () => {
    const { env, owner } = await clipSetup();
    mockProviders({ twitch: { token: { json: { ...CLIP_TOKEN, access_token: 'second-access-token' } } } });
    const revokes = mockRevokes();
    const { oauthCookie, state } = await beginClipFromLink(env, owner);
    await saveClipAccount(env, {
        twitchUserId: '77', displayName: 'First', accessToken: 'first-access-token', refreshToken: 'first-refresh-token', expiresAt: Date.now() + 3600 * 1000,
    });
    const response = await callback(env, 'twitch', { state, cookie: oauthCookie });
    await expectErrorRedirect(env, '', { response }, '/', 'The Twitch account was not connected. The connect link has expired or was used.');
    expect((await getClipAccount(env.DB)).twitchUserId).toBe('77');
    expect(revokes.tokens()).toEqual(['second-access-token', 'clip-refresh-token']);
});

test('a clip connect from a link works end to end: the cookie state matches the bound link, and the link is gone afterwards', async () => {
    const { env, owner } = await clipSetup();
    mockProviders({ twitch: { token: { json: CLIP_TOKEN } } });
    const token = await createClipConnectLink(env.DB, owner.user.id);
    const { response } = await get(env, `/clip-connect/${token}`);
    const location = new URL(response.headers.get('Location'));
    expect(location.searchParams.get('force_verify')).toBe('true');
    expect(location.searchParams.get('scope')).toBe('clips:edit');
    const oauthCookie = response.headers.getSetCookie()[0].split(';')[0];
    const saved = readSaved(oauthCookie);
    expect(saved.clip).toEqual({ fromLink: true });
    expect(saved.state).toBe(location.searchParams.get('state'));
    expect(await connectLinkRows(env.DB)).toEqual([expect.objectContaining({ state_hash: await sha256Hex(saved.state), user_id: owner.user.id })]);

    const done = await callback(env, 'twitch', { state: saved.state, cookie: oauthCookie });
    expect(done.headers.get('Location')).toBe('/');
    expect((await getClipAccount(env.DB)).displayName).toBe('Night');
    expect(await connectLinkRows(env.DB)).toEqual([]);

    const again = await get(env, `/clip-connect/${token}`);
    expect(again.response.status).toBe(400);
});

test('a clip connect from a link is refused when the bound link expired, and the new tokens are revoked', async () => {
    const { env, owner } = await clipSetup();
    mockProviders({ twitch: { token: { json: CLIP_TOKEN } } });
    const revokes = mockRevokes();
    const { oauthCookie, state } = await beginClipFromLink(env, owner);
    await expireConnectLinks(env.DB);
    const response = await callback(env, 'twitch', { state, cookie: oauthCookie });
    await expectErrorRedirect(env, '', { response }, '/', 'The Twitch account was not connected. The connect link has expired or was used.');
    expect(await count(env, 'clip_account')).toBe(0);
    expect(revokes.tokens()).toEqual(['clip-access-token', 'clip-refresh-token']);
});

test('a forged cookie that claims a connect link, with a state that no link holds, is refused, and the new tokens are revoked', async () => {
    const { env, owner } = await clipSetup();
    // A real link exists, but it is not bound to the state of the forged cookie.
    await createClipConnectLink(env.DB, owner.user.id);
    mockProviders({ twitch: { token: { json: CLIP_TOKEN } } });
    const revokes = mockRevokes();
    const { state } = await begin(env, 'twitch');
    const forged = { provider: 'twitch', state, codeVerifier: 'v', invite: null, link: null, clip: { fromLink: true } };
    const cookie = `__Host-oauth=${encodeURIComponent(JSON.stringify(forged))}`;
    const response = await callback(env, 'twitch', { state, cookie });
    await expectErrorRedirect(env, '', { response }, '/', 'The Twitch account was not connected. The connect link has expired or was used.');
    expect(await count(env, 'clip_account')).toBe(0);
    expect(await count(env, 'clip_connect_links')).toBe(1);
    expect(revokes.tokens()).toEqual(['clip-access-token', 'clip-refresh-token']);
});

test('cancelling at Twitch goes back to the Clips account page with an error, not the sign-in failed page', async () => {
    const { env, owner } = await clipSetup();
    const { calls } = mockProviders();
    const errors = errorCalls();
    const { oauthCookie, state } = await beginClip(env, owner.cookie);
    const response = await callbackAt(
        env,
        `/callback/twitch?error=access_denied&error_description=The+user+denied&code=the-auth-code&state=${state}`,
        `${oauthCookie}; ${owner.cookie}`
    );
    expect(response.headers.getSetCookie().some((c) => c.startsWith('__Host-oauth=;') && c.includes('Max-Age=0'))).toBe(true);
    await expectErrorRedirect(env, owner.cookie, { response }, CLIP_PATH, 'Twitch did not connect the account.');
    expect(calls.length).toBe(0);
    const logged = JSON.stringify(errors.mock.calls);
    expect(logged).not.toContain('the-auth-code');
    expect(logged).not.toContain('twitch-client-secret');
});

test('a failed code exchange in a clip connect goes back to the Clips account page with an error', async () => {
    const { env, owner } = await clipSetup();
    mockProviders({ twitch: { token: { status: 400, json: { error: 'invalid_grant' } } } });
    errorCalls();
    const { oauthCookie, state } = await beginClip(env, owner.cookie);
    const response = await callback(env, 'twitch', { state, cookie: `${oauthCookie}; ${owner.cookie}` });
    await expectErrorRedirect(env, owner.cookie, { response }, CLIP_PATH, 'Twitch did not connect the account.');
    expect(await getClipAccount(env.DB)).toBe(null);
});

test('a login cookie with a wrong clip field fails like any bad cookie', async () => {
    const env = makePortalEnv();
    mockProviders();
    errorCalls();
    const { state } = await begin(env, 'twitch');
    const base = { provider: 'twitch', state, codeVerifier: 'v', invite: null };
    const shapes = [
        { ...base, link: null, clip: { userId: 'one' } },
        { ...base, link: null, clip: { userId: 1.5 } },
        { ...base, link: null, clip: {} },
        { ...base, link: null, clip: 'main' },
        { ...base, link: null, clip: { userId: 1, fromLink: 'yes' } },
        { ...base, link: null, clip: { userId: 1, fromLink: null } },
        { ...base, link: null, clip: { userId: 1 } },
        { ...base, link: null, clip: { fromLink: false } },
        { ...base, link: null, clip: { userId: 1, fromLink: true } },
        { ...base, link: 1, clip: { userId: 1 } },
    ];
    for (const shape of shapes) {
        const cookie = `__Host-oauth=${encodeURIComponent(JSON.stringify(shape))}`;
        await assertSignInFailed(await callback(env, 'twitch', { state, cookie }), env);
    }
});

test('a clip target in a login cookie for a provider other than Twitch fails', async () => {
    const env = makePortalEnv();
    mockProviders();
    errorCalls();
    const { state } = await begin(env, 'discord');
    const saved = { provider: 'discord', state, codeVerifier: 'v', invite: null, link: null, clip: { userId: 1 } };
    const cookie = `__Host-oauth=${encodeURIComponent(JSON.stringify(saved))}`;
    await assertSignInFailed(await callback(env, 'discord', { state, cookie }), env);
});

test('sign-in and link starts store no clip target and ask for no clip scope', async () => {
    const env = makePortalEnv();
    const login = await begin(env, 'twitch');
    expect(readSaved(login.cookie).clip).toBe(null);
    expect(login.location.searchParams.get('scope')).toBe('');
    const { cookie } = await signIn(env, { provider: 'discord' });
    const link = await beginLink(env, 'twitch', cookie);
    expect(readSaved(link.oauthCookie).clip).toBe(null);
    expect(new URL(link.response.headers.get('Location')).searchParams.get('scope')).toBe('');
});
