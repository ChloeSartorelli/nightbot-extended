// The Twitch API calls for clips. Every request has a time limit.
// Never log a token or a response body.
import * as oauth from 'oauth4webapi';
import { logFailure } from '../../log.js';
import { REQUEST_TIMEOUT_MS, tokenRequestOptions } from '../../portal/auth/providers.js';

const HELIX_CLIPS_URL = 'https://api.twitch.tv/helix/clips';
const VALIDATE_URL = 'https://id.twitch.tv/oauth2/validate';
const CLIP_ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;
// The statuses that createClip() returns. commands.js handles each one.
const CLIP_ERROR_STATUSES = [400, 401, 403, 404, 429];
const MAX_CLIP_IDS = 100;
export const THUMBNAIL_HOSTS = ['static-cdn.jtvnw.net', 'clips-media-assets2.twitch.tv'];
const WATCH_HOSTS = ['clips.twitch.tv', 'www.twitch.tv'];

const isTwitchHost = (host) => host === 'twitch.tv' || host.endsWith('.twitch.tv');

function helixHeaders(provider, accessToken) {
    return { Authorization: `Bearer ${accessToken}`, 'Client-Id': provider.clientId };
}

// Returns true if `value` is a string that is not empty.
export function isUsableToken(value) {
    return typeof value === 'string' && value !== '';
}

// Turns a token response of Twitch into the tokens that are stored: { accessToken, refreshToken, expiresAt }
// (expiresAt in ms). A refresh answer can leave out the refresh token, so `fallbackRefreshToken` is used then.
// Throws if a token is missing, or if expires_in is not a positive number.
export function storedTokensFrom(response, fallbackRefreshToken = null) {
    const refreshToken = response.refresh_token ?? fallbackRefreshToken;
    if (!isUsableToken(response.access_token) || !isUsableToken(refreshToken)) {
        throw new Error('Twitch token answer has no usable tokens.');
    }
    if (!Number.isFinite(response.expires_in) || response.expires_in <= 0) {
        throw new Error('Twitch token answer has no usable expires_in.');
    }
    return {
        accessToken: response.access_token,
        refreshToken,
        expiresAt: Date.now() + response.expires_in * 1000,
    };
}

// Returns { accessToken, refreshToken, expiresAt } (expiresAt in ms), or { invalid: true } when
// Twitch says "Invalid refresh token". Throws for any other failure, so that the caller tries again later.
export async function refreshUserToken(provider, refreshToken) {
    const client = { client_id: provider.clientId };
    const response = await oauth.refreshTokenGrantRequest(
        provider.as,
        client,
        oauth.ClientSecretPost(provider.clientSecret),
        refreshToken,
        { ...tokenRequestOptions(provider), signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }
    );
    if (response.status === 400 || response.status === 401) {
        // Twitch's docs give 400 and 401 for this error. Only this message means the account must connect again.
        const body = await response.json().catch(() => null);
        if (typeof body?.message === 'string' && /invalid refresh token/i.test(body.message)) {
            return { invalid: true };
        }
        throw new Error(`Twitch token refresh failed with status ${response.status}.`);
    }
    return storedTokensFrom(await oauth.processRefreshTokenResponse(provider.as, client, response), refreshToken);
}

// Returns { valid: true } or { valid: false } (status 401). Throws for any other failure.
export async function validateToken(accessToken) {
    const response = await fetch(VALIDATE_URL, {
        headers: { Authorization: `OAuth ${accessToken}` },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    await response.body?.cancel();
    if (response.status === 401) {
        return { valid: false };
    }
    if (!response.ok) {
        throw new Error(`Twitch token check failed with status ${response.status}.`);
    }
    return { valid: true };
}

// Returns the URL if it is https and `isAllowedHost(hostname)` is true for its lowercase host. Otherwise null.
function safeHttpsUrl(value, isAllowedHost) {
    try {
        const url = new URL(value);
        return url.protocol === 'https:' && isAllowedHost(url.hostname.toLowerCase()) ? url.href : null;
    } catch {
        return null;
    }
}

// Returns { status: 'created', id, editUrl } or { status } for 400, 401, 403, 404, and 429.
// Throws for any other status, and when the answer is not usable.
export async function createClip(provider, accessToken, { broadcasterId, title, duration }) {
    const url = new URL(HELIX_CLIPS_URL);
    url.searchParams.set('broadcaster_id', broadcasterId);
    if (title !== null && title !== undefined) {
        url.searchParams.set('title', title);
    }
    url.searchParams.set('duration', String(duration));
    const response = await fetch(url, {
        method: 'POST',
        headers: helixHeaders(provider, accessToken),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (CLIP_ERROR_STATUSES.includes(response.status)) {
        await response.body?.cancel();
        return { status: response.status };
    }
    if (!response.ok) {
        throw new Error(`Twitch clip request failed with status ${response.status}.`);
    }
    const clip = (await response.json())?.data?.[0];
    if (typeof clip?.id !== 'string' || !CLIP_ID_PATTERN.test(clip.id)) {
        throw new Error('Twitch clip answer has no valid clip ID.');
    }
    return { status: 'created', id: clip.id, editUrl: safeHttpsUrl(clip.edit_url, isTwitchHost) };
}

function textOrNull(value) {
    return typeof value === 'string' ? value : null;
}

// The link to the past broadcast at the time of the clip, or null.
function vodUrlFrom(videoId, offset) {
    if (typeof videoId !== 'string' || !/^[0-9]+$/.test(videoId)) {
        return null;
    }
    if (!Number.isInteger(offset) || offset < 0) {
        return null;
    }
    const hours = Math.floor(offset / 3600);
    const minutes = Math.floor((offset % 3600) / 60);
    const seconds = offset % 60;
    return `https://www.twitch.tv/videos/${videoId}?t=${hours}h${minutes}m${seconds}s`;
}

// Returns a list of { id, title, watchUrl, thumbnailUrl, vodUrl } for the clips that Twitch still has.
// A URL is null unless it is https and on a Twitch host that is expected for it, so the page can use it as it is.
// Takes up to 100 IDs in one request. Throws on failure.
export async function getClips(provider, accessToken, ids) {
    const validIds = ids.filter((id) => CLIP_ID_PATTERN.test(id)).slice(0, MAX_CLIP_IDS);
    if (validIds.length === 0) {
        return [];
    }
    const url = new URL(HELIX_CLIPS_URL);
    for (const id of validIds) {
        url.searchParams.append('id', id);
    }
    const response = await fetch(url, {
        headers: helixHeaders(provider, accessToken),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
        throw new Error(`Twitch clips request failed with status ${response.status}.`);
    }
    const json = await response.json();
    if (!Array.isArray(json?.data)) {
        throw new Error('Twitch clips answer has no data list.');
    }
    const clips = [];
    for (const clip of json.data) {
        if (typeof clip?.id !== 'string' || !CLIP_ID_PATTERN.test(clip.id)) {
            continue;
        }
        clips.push({
            id: clip.id,
            title: textOrNull(clip.title),
            watchUrl: safeHttpsUrl(clip.url, (host) => WATCH_HOSTS.includes(host)),
            thumbnailUrl: safeHttpsUrl(clip.thumbnail_url, (host) => THUMBNAIL_HOSTS.includes(host)),
            vodUrl: vodUrlFrom(clip.video_id, clip.vod_offset),
        });
    }
    return clips;
}

// Revokes one token. Returns true if Twitch says 400 (the token is not valid), and false for any
// other answer or no answer. Never throws. Logs only the error name and message.
async function revokeToken(provider, token) {
    try {
        const response = await oauth.revocationRequest(
            provider.as,
            { client_id: provider.clientId },
            oauth.None(),
            token,
            { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }
        );
        await response.body?.cancel();
        return response.status === 400;
    } catch (error) {
        logFailure('Twitch token revoke failed', error);
        return false;
    }
}

// Revokes the access token and every refresh token, best effort. Never throws. Either token is null if it is missing.
// Twitch does not say if revoking an access token also ends the refresh token of the pair. It also does not say if a
// refresh ends the old refresh token. So the function revokes every token.
// If the access token is null, or Twitch says it is not valid, the function uses the refresh token to get a new pair.
// Then it revokes the new access token, the old refresh token, and the new refresh token. If Twitch says the refresh token is not valid, nothing
// is left to revoke.
export async function revokeTokens(provider, { accessToken, refreshToken }) {
    const refreshTokens = new Set();
    if (refreshToken !== null) {
        refreshTokens.add(refreshToken);
    }
    const needsRefresh = accessToken === null || await revokeToken(provider, accessToken);
    if (needsRefresh && refreshToken !== null) {
        try {
            const refreshed = await refreshUserToken(provider, refreshToken);
            if (refreshed.invalid) {
                return;
            }
            await revokeToken(provider, refreshed.accessToken);
            refreshTokens.add(refreshed.refreshToken);
        } catch (error) {
            logFailure('Twitch token refresh for revoke failed', error);
        }
    }
    for (const token of refreshTokens) {
        await revokeToken(provider, token);
    }
}
