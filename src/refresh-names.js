// Refreshes login display names. Runs from the Worker's cron trigger, every hour.
//
// Twitch: one app access token (client credentials), then Helix "Get Users" in batches of TWITCH_IDS_PER_REQUEST IDs.
// The IDs of the community Twitch channels go in the same requests as the login IDs.
// Discord: only when DISCORD_BOT_TOKEN is set. One request per user, one after the other.
//
// Each run stays within SUBREQUEST_LIMIT (see src/limits.js), and keeps a spare subrequest.
// A run makes these subrequests, at most:
//   - TWITCH_TOKEN_REQUESTS for the app access token.
//   - TWITCH_USER_REQUESTS for Helix "Get Users".
//   - DISCORD_LOOKUPS_PER_RUN for Discord.
//   - D1_QUERIES_PER_RUN for D1:
//       - Twitch uses three: the channel list, the login list, and one save batch for login and channel names.
//       - Discord uses two: the login list and the save batch.
//
// A login is marked as checked when:
//   - The provider answered for it (see lookupDiscordUser() for Discord). A Twitch login that
//     is not in a good answer counts as answered.
//   - Its ID has the wrong format, so it can never match.
// A login is retried in the next hourly run when:
//   - The request for it threw or failed.
//   - The Discord lookups stopped before it (see lookupDiscordUser()).
// A community channel in a failed request is not renamed. The next run checks it again.
// A name that the provider does not return is left alone.
import { CHANNELS_WARNING_AT, MAX_CHANNELS_PER_RUN, SUBREQUEST_LIMIT } from './limits.js';
import { logCapacityWarning, logFailure } from './log.js';
import {
    REQUEST_TIMEOUT_MS,
    TWITCH_IDS_PER_REQUEST,
    discordBotHeaders,
    discordUserUrl,
    displayNameFromUser,
    fetchTwitchUsers,
    getAppAccessToken,
    getProvider,
    isValidProviderId,
    twitchUsersUrl,
} from './portal/auth/providers.js';
import { listTwitchChannels, twitchChannelNameStatements } from './portal/store/communities.js';
import { listDueLogins, saveRefreshResults } from './portal/store/users.js';

export const D1_QUERIES_PER_RUN = 5;
const SPARE_SUBREQUESTS = 1;
const FETCH_LIMIT = SUBREQUEST_LIMIT - D1_QUERIES_PER_RUN - SPARE_SUBREQUESTS;
const TWITCH_TOKEN_REQUESTS = 1;
const TWITCH_USER_REQUESTS = 8;
const DISCORD_LOOKUPS_PER_RUN = FETCH_LIMIT - TWITCH_TOKEN_REQUESTS - TWITCH_USER_REQUESTS;
const TWITCH_IDS_PER_RUN = TWITCH_IDS_PER_REQUEST * TWITCH_USER_REQUESTS;

// An ID in the wrong format can never match a provider user. Such a login counts as checked
// and is not sent to the provider.
function hasValidId(login) {
    return isValidProviderId(login.providerUserId);
}

// A stored channel ID in the wrong format is not sent to Twitch. twitchUsersUrl() throws on such an ID,
// and the whole request would fail. Only a manual database edit can store such an ID,
// because lookupChannel() in src/portal/pages/channel.jsx checks the ID before it is saved.
function hasValidChannelId(channel) {
    return isValidProviderId(channel.id);
}

// Logs how many logins and community channels had a bad ID in this run. It logs the count only, never the IDs.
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

// One provider failing must not stop the other.
async function runPart(provider, run) {
    try {
        return await run();
    } catch (error) {
        logFailure('Name refresh failed', error, { provider });
        return { error: true };
    }
}

// Lists the community channels. If the list fails, it logs the failure and returns an empty list,
// so the login refresh still runs. The query reads one row more than the limit.
// That extra row shows that a channel is left out. The warning count is therefore at most MAX_CHANNELS_PER_RUN + 1.
async function listChannels(env) {
    let channels;
    try {
        channels = await listTwitchChannels(env.DB, { limit: MAX_CHANNELS_PER_RUN + 1 });
    } catch (error) {
        logFailure('Channel list failed', error, { provider: 'twitch' });
        return [];
    }
    logCapacityWarning('refresh-names', 'channel', channels.length, {
        warningAt: CHANNELS_WARNING_AT,
        limit: MAX_CHANNELS_PER_RUN,
    });
    return channels.slice(0, MAX_CHANNELS_PER_RUN);
}

// Compares the names that the provider returned with the saved names.
// `entries` is a list of { id, name }. Returns
//   checkedIds: the IDs that the provider answered for.
//   changed:    a Map of ID -> new name, for the entries whose name is different.
// A name that the provider does not return is left alone.
function findNameChanges(entries, names, answeredIds) {
    const checkedIds = [];
    const changed = new Map();
    for (const { id, name: savedName } of entries) {
        if (!answeredIds.has(id)) {
            continue;
        }
        checkedIds.push(id);
        const name = names.get(id);
        if (name !== undefined && name !== savedName) {
            changed.set(id, name);
        }
    }
    return { checkedIds, changed };
}

// Returns { checked, renamed, failed, channels: { checked, renamed, failed } }, or { skipped: true }.
// Each run first lists the community channels, up to MAX_CHANNELS_PER_RUN. It checks all of them every run.
// Due logins from listDueLogins() fill the Helix IDs that are left.
async function refreshTwitch(env, now) {
    const provider = getProvider(env, 'twitch');
    if (!provider) {
        return { skipped: true };
    }
    const channels = await listChannels(env);
    const logins = await listDueLogins(env.DB, 'twitch', { limit: TWITCH_IDS_PER_RUN - channels.length, now });
    if (logins.length === 0 && channels.length === 0) {
        return { checked: 0, renamed: 0, failed: 0, channels: { checked: 0, renamed: 0, failed: 0 } };
    }

    // Only IDs in the right format go to Twitch. A login with a bad ID counts as checked.
    const validLogins = [];
    const invalidIds = [];
    for (const login of logins) {
        if (hasValidId(login)) {
            validLogins.push(login);
        } else {
            invalidIds.push(login.providerUserId);
        }
    }
    const validChannels = channels.filter(hasValidChannelId);
    const invalidChannelCount = channels.length - validChannels.length;
    logInvalidIds('twitch', invalidIds.length + invalidChannelCount);

    // One list of IDs for both. A login and a channel can be the same Twitch user.
    const ids = new Set(validChannels.map((channel) => channel.id));
    for (const login of validLogins) {
        ids.add(login.providerUserId);
    }
    const { names, answeredIds, failed } = await fetchTwitchNamesInBatches(provider, [...ids]);

    // A login that Twitch did not return is checked too, because Twitch answered.
    const loginChanges = findNameChanges(
        validLogins.map((login) => ({ id: login.providerUserId, name: login.displayName })),
        names,
        answeredIds
    );
    const checkedIds = [...loginChanges.checkedIds, ...invalidIds];
    const channelChanges = findNameChanges(validChannels, names, answeredIds);

    // One save batch for the login and channel results.
    await saveRefreshResults(env.DB, 'twitch', {
        checkedIds,
        names: loginChanges.changed,
        extraStatements: twitchChannelNameStatements(env.DB, channelChanges.changed),
    }, now);
    return {
        checked: checkedIds.length,
        renamed: loginChanges.changed.size,
        failed,
        channels: {
            checked: channelChanges.checkedIds.length,
            renamed: channelChanges.changed.size,
            failed: validChannels.length - channelChanges.checkedIds.length,
        },
    };
}

// Asks Twitch for the IDs in requests of TWITCH_IDS_PER_REQUEST. Returns
//   names:       a Map of Twitch user ID -> cleaned display name, for the users that Twitch returned.
//   answeredIds: a Set of the IDs in the requests that Twitch answered.
//   failed:      how many requests failed.
async function fetchTwitchNamesInBatches(provider, ids) {
    const names = new Map();
    const answeredIds = new Set();
    let failed = 0;
    if (ids.length === 0) {
        return { names, answeredIds, failed };
    }
    const accessToken = await getAppAccessToken(provider);
    for (let start = 0; start < ids.length; start += TWITCH_IDS_PER_REQUEST) {
        const chunk = ids.slice(start, start + TWITCH_IDS_PER_REQUEST);
        try {
            const users = await fetchTwitchUsers(provider, accessToken, twitchUsersUrl(chunk));
            for (const user of users) {
                const name = displayNameFromUser('twitch', user);
                if (typeof user?.id === 'string' && name !== '') {
                    names.set(user.id, name);
                }
            }
            for (const id of chunk) {
                answeredIds.add(id);
            }
        } catch (error) {
            failed++;
            logFailure('Name refresh failed', error, { provider: 'twitch' });
        }
    }
    return { names, answeredIds, failed };
}

// Returns { checked, renamed, failed, stopped }, or { skipped: true }.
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
            logFailure('Name refresh failed', error, { provider: 'discord' });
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
