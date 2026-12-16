// Refreshes login display names. Runs from the Worker's cron trigger, every hour.
//
// Twitch: one app access token (client credentials), then Helix "Get Users" in batches of IDs.
// Discord: only when DISCORD_BOT_TOKEN is set. One request per user, one after the other.
//
// A run on the free plan can make 50 subrequests. D1 queries count toward the 50, and a
// db.batch() counts as one query. See https://developers.cloudflare.com/d1/platform/limits/
// One run uses 44 requests: 1 token, 8 Helix, and 35 Discord. It also makes 4 D1 queries:
// 2 lists and 2 save batches. The total is 48, under the limit of 50.
// The constants below set these numbers.
//
// Each run takes the logins that listDueLogins() returns as due.
//
// A login is marked as checked when:
//   - The provider answered for it (see lookupDiscordUser() for Discord). A Twitch login that
//     is not in a good answer counts as answered.
//   - Its ID has the wrong format, so it can never match.
// A login is retried in the next hourly run when:
//   - The request for it threw or failed.
//   - The Discord lookups stopped before it (see lookupDiscordUser()).
// A name that the provider does not return is left alone.
import * as oauth from 'oauth4webapi';
import {
    REQUEST_TIMEOUT_MS,
    TWITCH_IDS_PER_REQUEST,
    discordBotHeaders,
    discordUserUrl,
    displayNameFromUser,
    getProvider,
    isValidProviderId,
    tokenRequestOptions,
    twitchUsersUrl,
} from './portal/auth/providers.js';
import { listDueLogins, saveRefreshResults } from './portal/store/users.js';

const FETCH_LIMIT = 44;
const TWITCH_TOKEN_REQUESTS = 1;
const TWITCH_USER_REQUESTS = 8;
const DISCORD_LOOKUPS_PER_RUN = FETCH_LIMIT - TWITCH_TOKEN_REQUESTS - TWITCH_USER_REQUESTS;

// An ID in the wrong format can never match a provider user. Such a login counts as checked
// and is not sent to the provider.
function hasValidId(login) {
    return isValidProviderId(login.providerUserId);
}

// Logs how many logins had a bad ID in this run. It logs the count only, never the IDs.
function logInvalidIds(provider, invalidIds) {
    if (invalidIds > 0) {
        console.log(JSON.stringify({ task: 'refresh-names', provider, invalidIds }));
    }
}

// Refreshes login names for both providers. Tests pass `now` to fix the date.
export async function refreshNames(env, { now = Date.now() } = {}) {
    const summary = {};
    summary.twitch = await runPart('twitch', () => refreshTwitch(env, now));
    summary.discord = await runPart('discord', () => refreshDiscord(env, now));
    console.log(JSON.stringify({ task: 'refresh-names', ...summary }));
}

// Logs only the error type and message.
function logFailure(provider, error) {
    console.error('Name refresh failed', { provider, name: error?.name, message: error?.message });
}

// One provider failing must not stop the other.
async function runPart(provider, run) {
    try {
        return await run();
    } catch (error) {
        logFailure(provider, error);
        return { error: true };
    }
}

// Both refresh functions return { checked, renamed, failed } (Discord adds `stopped`), or { skipped: true }.
async function refreshTwitch(env, now) {
    const provider = getProvider(env, 'twitch');
    if (!provider) {
        return { skipped: true };
    }
    const logins = await listDueLogins(env.DB, 'twitch', { limit: TWITCH_IDS_PER_REQUEST * TWITCH_USER_REQUESTS, now });
    if (logins.length === 0) {
        return { checked: 0, renamed: 0, failed: 0 };
    }

    const accessToken = await getAppAccessToken(provider);

    // New names, keyed by provider user ID.
    const changed = new Map();
    const checkedIds = [];
    let failed = 0;
    let invalidIds = 0;
    for (let start = 0; start < logins.length; start += TWITCH_IDS_PER_REQUEST) {
        const chunk = logins.slice(start, start + TWITCH_IDS_PER_REQUEST);
        const validIds = chunk.filter(hasValidId).map((login) => login.providerUserId);
        invalidIds += chunk.length - validIds.length;
        try {
            const names = validIds.length === 0 ? new Map() : await fetchTwitchNames(provider, accessToken, validIds);
            for (const login of chunk) {
                const name = names.get(login.providerUserId);
                if (name !== undefined && name !== login.displayName) {
                    changed.set(login.providerUserId, name);
                }
                // Twitch answered, so a login that it did not return is checked too.
                checkedIds.push(login.providerUserId);
            }
        } catch (error) {
            failed++;
            logFailure('twitch', error);
        }
    }
    logInvalidIds('twitch', invalidIds);
    await saveRefreshResults(env.DB, 'twitch', { checkedIds, names: changed }, now);
    return { checked: checkedIds.length, renamed: changed.size, failed };
}

async function getAppAccessToken(provider) {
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

// Returns a Map of Twitch user ID -> cleaned display name, for the users that Twitch returned.
// Throws if the answer is not usable.
async function fetchTwitchNames(provider, accessToken, ids) {
    const response = await fetch(twitchUsersUrl(ids), {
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

    const names = new Map();
    for (const user of json.data) {
        const name = displayNameFromUser('twitch', user);
        if (typeof user?.id === 'string' && name !== '') {
            names.set(user.id, name);
        }
    }
    return names;
}

async function refreshDiscord(env, now) {
    const botToken = env.DISCORD_BOT_TOKEN;
    if (!botToken) {
        return { skipped: true };
    }
    const logins = await listDueLogins(env.DB, 'discord', { limit: DISCORD_LOOKUPS_PER_RUN, now });

    const changed = new Map();
    const checkedIds = [];
    let failed = 0;
    let stopped = false;
    let invalidIds = 0;
    lookups: for (const login of logins) {
        if (!hasValidId(login)) {
            invalidIds++;
            checkedIds.push(login.providerUserId);
            continue;
        }
        let result;
        try {
            result = await lookupDiscordUser(botToken, login.providerUserId);
        } catch (error) {
            // No answer from Discord. The login is tried again in the next run.
            failed++;
            logFailure('discord', error);
            continue;
        }
        switch (result.kind) {
            case 'stop':
                // Every later lookup would get the same answer. The logins are retried in the next run.
                stopped = true;
                if (result.status !== 429) {
                    console.error('Name refresh stopped', { provider: 'discord', status: result.status });
                }
                break lookups;
            case 'found':
                checkedIds.push(login.providerUserId);
                if (result.name !== login.displayName) {
                    changed.set(login.providerUserId, result.name);
                }
                break;
            case 'unknown':
                checkedIds.push(login.providerUserId);
                break;
        }
    }
    logInvalidIds('discord', invalidIds);
    await saveRefreshResults(env.DB, 'discord', { checkedIds, names: changed }, now);
    return { checked: checkedIds.length, renamed: changed.size, failed, stopped };
}

// Looks up one Discord user. Which status leads to which outcome:
//   { kind: 'found', name }   Discord answered 200 with a name. The login is checked.
//   { kind: 'unknown' }       Discord answered 404, or 200 with no usable name. The login is checked.
//   { kind: 'stop', status }  429, 401, or 403: every later lookup would get the same answer.
//                             The lookups stop, and this login and the later ones are retried.
// Throws for any other status, and when the answer is not usable. The login is retried.
async function lookupDiscordUser(botToken, id) {
    const response = await fetch(discordUserUrl(id), {
        headers: discordBotHeaders(botToken),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if ([429, 401, 403].includes(response.status)) {
        return { kind: 'stop', status: response.status };
    }
    if (response.status === 404) {
        return { kind: 'unknown' };
    }
    if (!response.ok) {
        throw new Error(`Discord user request failed with status ${response.status}.`);
    }
    const name = displayNameFromUser('discord', await response.json());
    return name === '' ? { kind: 'unknown' } : { kind: 'found', name };
}
