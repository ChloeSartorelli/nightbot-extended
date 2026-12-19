// Login providers. A provider is enabled only if its client ID and secret are set.
import * as oauth from 'oauth4webapi';

// Every provider fact is here: names, URLs, how to read a name, and the ID format.
const PROVIDER_ID_PATTERN = /^[0-9]{1,32}$/;
const DISCORD_API = 'https://discord.com/api/v10';
// The time limit of every request to a provider.
export const REQUEST_TIMEOUT_MS = 10_000;

// The most user IDs that one Twitch "Get Users" request takes.
export const TWITCH_IDS_PER_REQUEST = 100;

const PROVIDERS = {
    twitch: {
        label: 'Twitch',
        clientIdKey: 'TWITCH_CLIENT_ID',
        clientSecretKey: 'TWITCH_CLIENT_SECRET',
        as: {
            issuer: 'https://id.twitch.tv/oauth2',
            authorization_endpoint: 'https://id.twitch.tv/oauth2/authorize',
            token_endpoint: 'https://id.twitch.tv/oauth2/token',
            revocation_endpoint: 'https://id.twitch.tv/oauth2/revoke',
        },
        // Twitch has two scope rules that the OAuth library does not expect. It returns "scope" in the token response as an
        // array, but the OAuth library accepts only a string: see fetchTokenWithStringScope().
        // And it marks "scope" as required in the authorize request, so we send it empty.
        tokenScopeIsArray: true,
        scope: '',
        // Extra authorize parameters for when we ask for more permission than before: adding a login, or
        // connecting a clip account. They make the provider show its approval page, so a link that
        // another site started cannot finish by itself.
        linkParameters: { force_verify: 'true' },
        profileUrl: 'https://api.twitch.tv/helix/users',
        profileHeaders: (accessToken, clientId) => ({
            Authorization: `Bearer ${accessToken}`,
            'Client-Id': clientId,
        }),
        // `user` is one user object of the API.
        nameFromUser: (user) => user?.display_name || user?.login,
        parseProfile: (json) => cleanProfile(json?.data?.[0]?.id, PROVIDERS.twitch.nameFromUser(json?.data?.[0])),
    },
    discord: {
        label: 'Discord',
        clientIdKey: 'DISCORD_CLIENT_ID',
        clientSecretKey: 'DISCORD_CLIENT_SECRET',
        as: {
            issuer: 'https://discord.com',
            authorization_endpoint: 'https://discord.com/oauth2/authorize',
            token_endpoint: `${DISCORD_API}/oauth2/token`,
        },
        tokenScopeIsArray: false,
        scope: 'identify',
        linkParameters: { prompt: 'consent' },
        profileUrl: `${DISCORD_API}/users/@me`,
        profileHeaders: (accessToken) => ({ Authorization: `Bearer ${accessToken}` }),
        nameFromUser: (user) => user?.global_name || user?.username,
        parseProfile: (json) => cleanProfile(json?.id, PROVIDERS.discord.nameFromUser(json)),
    },
};

// The display name of a provider ("Twitch"). A provider that is not known gets its ID.
export function providerLabel(id) {
    return Object.hasOwn(PROVIDERS, id) ? PROVIDERS[id].label : id;
}

// The cleaned display name from a user object of the Twitch or Discord API, or '' if it has none.
export function displayNameFromUser(providerId, user) {
    return cleanDisplayName(PROVIDERS[providerId].nameFromUser(user));
}

// True if the value is a provider user ID: a string of 1 to 32 digits.
export function isValidProviderId(id) {
    return typeof id === 'string' && PROVIDER_ID_PATTERN.test(id);
}

function assertValidId(id) {
    if (!isValidProviderId(id)) {
        throw new Error('A provider user ID must be digits only.');
    }
}

// The URL that returns one Discord user. Throws if the ID is not valid (see isValidProviderId()),
// so that a URL is never built from text that has not been checked.
export function discordUserUrl(id) {
    assertValidId(id);
    return `${DISCORD_API}/users/${id}`;
}

// The URL of the Twitch "Get Users" request for these IDs. Throws if an ID does not match
// isValidProviderId().
export function twitchUsersUrl(ids) {
    const url = new URL(PROVIDERS.twitch.profileUrl);
    for (const id of ids) {
        assertValidId(id);
        url.searchParams.append('id', id);
    }
    return url;
}

// Sends a Twitch "Get Users" request and returns the `data` list of the answer.
// Throws if the request fails or the answer has no list.
export async function fetchTwitchUsers(provider, accessToken, url) {
    const response = await fetch(url, {
        headers: provider.profileHeaders(accessToken, provider.clientId),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
        throw new Error(`Twitch users request failed with status ${response.status}.`);
    }
    const json = await response.json();
    if (!Array.isArray(json?.data)) {
        throw new Error('Twitch users answer has no data list.');
    }
    return json.data;
}

// The most characters in a Twitch channel name (login).
export const MAX_LOGIN_LENGTH = 25;

// The format of a Twitch channel name (login): 1 to 25 letters, digits, or "_".
export const TWITCH_LOGIN_PATTERN = new RegExp(`^[A-Za-z0-9_]{1,${MAX_LOGIN_LENGTH}}$`);

// The URL of the Twitch "Get Users" request for one login name. Throws if the login does not
// match TWITCH_LOGIN_PATTERN.
export function twitchUserByLoginUrl(login) {
    if (typeof login !== 'string' || !TWITCH_LOGIN_PATTERN.test(login)) {
        throw new Error('A Twitch login must be 1 to 25 letters, digits, or underscores.');
    }
    const url = new URL(PROVIDERS.twitch.profileUrl);
    url.searchParams.append('login', login);
    return url;
}

// The headers for a Discord request that uses the bot token (not a user's token).
export function discordBotHeaders(botToken) {
    return { Authorization: `Bot ${botToken}` };
}

// Returns the provider with its credentials, or null if it is unknown or not enabled.
export function getProvider(env, id) {
    if (!Object.hasOwn(PROVIDERS, id)) {
        return null;
    }
    const definition = PROVIDERS[id];
    const clientId = env[definition.clientIdKey];
    const clientSecret = env[definition.clientSecretKey];
    if (!clientId || !clientSecret) {
        return null;
    }
    return { id, ...definition, clientId, clientSecret };
}

export function enabledProviders(env) {
    return Object.keys(PROVIDERS).map((id) => getProvider(env, id)).filter((provider) => provider !== null);
}

// Returns an app access token (client credentials). Throws if the request fails.
export async function getAppAccessToken(provider) {
    const client = { client_id: provider.clientId };
    const response = await oauth.clientCredentialsGrantRequest(
        provider.as,
        client,
        oauth.ClientSecretPost(provider.clientSecret),
        {},
        { ...tokenRequestOptions(provider), signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }
    );
    const tokens = await oauth.processClientCredentialsResponse(provider.as, client, response);
    return tokens.access_token;
}

// Options for the OAuth library's token request.
export function tokenRequestOptions(provider) {
    if (!provider.tokenScopeIsArray) {
        return undefined;
    }
    return { [oauth.customFetch]: fetchTokenWithStringScope };
}

// Fix for `tokenScopeIsArray`: join an array scope into the standard space-separated string
// before the library reads the response. The library still sends the request and validates it.
async function fetchTokenWithStringScope(url, init) {
    const response = await fetch(url, init);
    if (!response.ok) {
        return response;
    }
    let json;
    try {
        json = await response.clone().json();
    } catch {
        return response;
    }
    if (!Array.isArray(json?.scope)) {
        return response;
    }
    json.scope = json.scope.join(' ');
    // The body changed, so the old length and encoding no longer apply.
    const headers = new Headers(response.headers);
    headers.delete('content-length');
    headers.delete('content-encoding');
    return new Response(JSON.stringify(json), {
        status: response.status,
        statusText: response.statusText,
        headers,
    });
}

// Returns { id, displayName }. Throws if the provider's answer is not usable.
export async function fetchProfile(provider, accessToken) {
    const response = await fetch(provider.profileUrl, {
        headers: provider.profileHeaders(accessToken, provider.clientId),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
        throw new Error(`${provider.label} profile request failed with status ${response.status}.`);
    }
    return provider.parseProfile(await response.json());
}

// Trims a display name from a provider and shortens it to 100 characters. Returns '' if it is not usable.
function cleanDisplayName(name) {
    return typeof name === 'string' ? name.trim().slice(0, 100) : '';
}

function cleanProfile(id, name) {
    if (!isValidProviderId(id)) {
        throw new Error('The provider did not return a valid user ID.');
    }
    const displayName = cleanDisplayName(name);
    if (displayName === '') {
        throw new Error('The provider did not return a display name.');
    }
    return { id, displayName };
}
