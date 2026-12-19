// MSW handler builders for the Twitch and Discord APIs. Use them with network.use(...).
// Each builder takes an optional { status, json } and an optional `calls` array.
// Every request is pushed to `calls` as { url, method, headers, body }.
import { http, HttpResponse } from 'msw';
import { network } from '../network.js';

export const TOKEN_URLS = {
    twitch: 'https://id.twitch.tv/oauth2/token',
    discord: 'https://discord.com/api/v10/oauth2/token',
};
export const PROFILE_URLS = {
    twitch: 'https://api.twitch.tv/helix/users',
    discord: 'https://discord.com/api/v10/users/@me',
};
// Discord's lookup of any user by ID. Needs a bot token.
export const DISCORD_USER_URL = 'https://discord.com/api/v10/users/:id';

export const DEFAULT_PROFILES = {
    twitch: { data: [{ id: '11785491', login: 'night', display_name: 'Night' }] },
    discord: { id: '555', username: 'night', global_name: 'Night Global' },
};

// Twitch returns "scope" as an array. Discord returns a string.
export const DEFAULT_TOKENS = {
    twitch: { access_token: 'twitch-access-token', token_type: 'bearer', expires_in: 3600, refresh_token: 'r', scope: [] },
    discord: { access_token: 'discord-access-token', token_type: 'Bearer', expires_in: 3600, refresh_token: 'r', scope: 'identify' },
};

// A handler for `method` and `url` that records the request and answers with `json`.
// `json` can also be a function (request) => json, for answers that depend on the request.
export function recordingHandler(method, url, { status = 200, json, headers } = {}, calls = []) {
    return http[method](url, async ({ request }) => {
        const body = await request.clone().text();
        calls.push({
            url: request.url,
            method: request.method,
            headers: request.headers,
            body: body === '' ? null : body,
        });
        const data = typeof json === 'function' ? json(request) : json;
        return HttpResponse.json(data, { status, headers });
    });
}

export function twitchTokenHandler(options = {}, calls = []) {
    return recordingHandler('post', TOKEN_URLS.twitch, { json: DEFAULT_TOKENS.twitch, ...options }, calls);
}

export function discordTokenHandler(options = {}, calls = []) {
    return recordingHandler('post', TOKEN_URLS.discord, { json: DEFAULT_TOKENS.discord, ...options }, calls);
}

// Twitch Helix "Get Users".
export function twitchUsersHandler(options = {}, calls = []) {
    return recordingHandler('get', PROFILE_URLS.twitch, { json: DEFAULT_PROFILES.twitch, ...options }, calls);
}

export const CLIPS_URL = 'https://api.twitch.tv/helix/clips';
export const VALIDATE_URL = 'https://id.twitch.tv/oauth2/validate';
export const REVOKE_URL = 'https://id.twitch.tv/oauth2/revoke';

// Twitch "Create Clip". The default answer is 202 with one clip.
export function twitchCreateClipHandler(options = {}, calls = []) {
    return recordingHandler('post', CLIPS_URL, {
        status: 202,
        json: { data: [{ id: 'AwkwardHelplessSalamander', edit_url: 'https://clips.twitch.tv/AwkwardHelplessSalamander/edit' }] },
        ...options,
    }, calls);
}

// Twitch "Get Clips".
export function twitchGetClipsHandler(options = {}, calls = []) {
    return recordingHandler('get', CLIPS_URL, { json: { data: [] }, ...options }, calls);
}

// Twitch "Validate". The default answer is 200.
export function twitchValidateHandler(options = {}, calls = []) {
    return recordingHandler('get', VALIDATE_URL, { json: { client_id: 'twitch-client', user_id: '1' }, ...options }, calls);
}

// Twitch "Revoke". Twitch answers 200 with no body. `statuses` is a list of answers, one per request in order
// (the last one repeats). Without it, every request gets `status`.
export function twitchRevokeHandler(options = {}, calls = []) {
    const statuses = options.statuses ?? [options.status ?? 200];
    return http.post(REVOKE_URL, async ({ request }) => {
        const status = statuses[Math.min(calls.length, statuses.length - 1)];
        calls.push({ url: request.url, method: request.method, headers: request.headers, body: await request.clone().text() });
        return new HttpResponse(null, { status });
    });
}

// Discord "Get Current User".
export function discordMeHandler(options = {}, calls = []) {
    return recordingHandler('get', PROFILE_URLS.discord, { json: DEFAULT_PROFILES.discord, ...options }, calls);
}

// Discord "Get User" by ID.
export function discordUserHandler(options = {}, calls = []) {
    return recordingHandler('get', DISCORD_USER_URL, options, calls);
}

// Sets up the sign-in servers of both providers. Returns { calls }, a list of every request.
// `responses` can change { token: { status, json }, profile: { status, json } } for each provider.
export function mockProviders(responses = {}) {
    const calls = [];
    network.use(
        twitchTokenHandler(responses.twitch?.token, calls),
        twitchUsersHandler(responses.twitch?.profile, calls),
        discordTokenHandler(responses.discord?.token, calls),
        discordMeHandler(responses.discord?.profile, calls)
    );
    return { calls };
}
