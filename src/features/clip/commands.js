// The chat command for clips. A thin wrapper over store.js and twitch.js.
// Every reply is a fixed text, or "Clip created:" and the clip link. A reply never repeats the name that a viewer typed.
import { logFailure } from '../../log.js';
import { getTwitchChannel } from '../../portal/store/communities.js';
import { normaliseText } from '../../shared/normalise-text.js';
import {
    clearClipForbidden,
    getClipAccessToken,
    getClipProvider,
    getClipSettings,
    recordClip,
    setClipForbidden,
    setClipTokenBroken,
} from './store.js';
import { createClip } from './twitch.js';

const MAX_TEXT_LENGTH = 100;

const REPLIES = {
    noChannel: 'This community has no Twitch channel yet. Ask a system owner to set it in Nightbot Extended.',
    setup: 'Clips are not set up yet. Ask a system owner to finish the setup in Nightbot Extended.',
    noAccount: 'No Twitch account is connected for clips. Ask a system owner to connect one in Nightbot Extended.',
    reconnect: 'The Twitch account for clips needs to be connected again. Ask a system owner to do this in Nightbot Extended.',
    forbidden: 'The Twitch account for clips cannot make clips of this channel.',
    notLive: 'The channel is not live, so there is nothing to clip.',
    badTitle: 'Twitch did not accept that clip name. Try another one.',
    badRequest: 'Twitch could not make that clip.',
    busy: 'Twitch is busy. Try again in a moment.',
};

// Normalises the text and keeps the first 100 code points. Returns null if nothing is left.
function cleanText(value) {
    const text = Array.from(normaliseText(value)).slice(0, MAX_TEXT_LENGTH).join('');
    return text === '' ? null : text;
}

// Makes the clip. On 401, refreshes the token once and tries once more.
// Returns the createClip() result with `twitchUserId` (the account that made the clip), or
// { unavailable } (a key of REPLIES). An account that must connect again is already marked.
async function makeClip(env, provider, request) {
    const token = await getClipAccessToken(env);
    if (token.unavailable) {
        return token;
    }
    const first = await createClip(provider, token.accessToken, request);
    if (first.status !== 401) {
        return { ...first, twitchUserId: token.twitchUserId };
    }

    const retryToken = await getClipAccessToken(env, { forceRefresh: true });
    if (retryToken.unavailable) {
        return retryToken;
    }
    const second = await createClip(provider, retryToken.accessToken, request);
    if (second.status === 401) {
        // Twitch refused a token that was just refreshed.
        await setClipTokenBroken(env.DB, retryToken.ciphertext);
        return { unavailable: 'reconnect' };
    }
    return { ...second, twitchUserId: retryToken.twitchUserId };
}

// Saves the new clip. A failure here is logged and does not stop the reply, because Twitch has made the clip.
// The two saves are separate, so that one failing does not stop the other.
async function saveCreatedClip(db, communityId, result, { title, user }) {
    try {
        await recordClip(db, communityId, {
            clipId: result.id,
            editUrl: result.editUrl,
            title,
            requestedBy: cleanText(user?.displayName),
            twitchUserId: result.twitchUserId,
        });
    } catch (error) {
        logFailure('Clip record failed', error);
    }
    try {
        await clearClipForbidden(db, communityId);
    } catch (error) {
        logFailure('Clip problem clear failed', error);
    }
}

// Marks the community as refused by Twitch. A failure is logged and does not stop the reply.
async function markForbidden(db, communityId, twitchUserId) {
    try {
        await setClipForbidden(db, communityId, twitchUserId);
    } catch (error) {
        logFailure('Clip problem save failed', error);
    }
}

const clip = {
    modOnly: false,
    platforms: ['twitch'],
    query: 'name=$(querystring)',
    usage: '!clip [name]',
    description: 'Makes a Twitch clip of the last seconds of the stream. The length is set on the Clips page in Nightbot Extended. '
        + 'If the Clips page allows it, the name becomes the title of the clip. The bot replies with "Clip created:" and the link to the clip.',
    examples: [
        { input: '!clip Lily is not a ninja', reply: 'Clip created: https://clips.twitch.tv/AwkwardHelplessSalamander' },
    ],
    async run({ db, env, community, params, user }) {
        // The channel always comes from the community. Never read it from the Nightbot-Channel header.
        const channel = await getTwitchChannel(db, community.id);
        if (!channel) {
            return REPLIES.noChannel;
        }
        const provider = getClipProvider(env);
        if (!provider) {
            return REPLIES.setup;
        }

        const { duration, viewerTitles } = await getClipSettings(db, community.id);
        const title = viewerTitles ? cleanText(params.get('name')) : null;
        const result = await makeClip(env, provider, { broadcasterId: channel.id, title, duration });

        if (result.unavailable) {
            return REPLIES[result.unavailable];
        }
        switch (result.status) {
            case 'created':
                await saveCreatedClip(db, community.id, result, { title, user });
                return `Clip created: https://clips.twitch.tv/${result.id}`;
            case 403:
                await markForbidden(db, community.id, result.twitchUserId);
                return REPLIES.forbidden;
            case 404:
                return REPLIES.notLive;
            case 400:
                return title === null ? REPLIES.badRequest : REPLIES.badTitle;
            case 429:
                return REPLIES.busy;
            default:
                throw new Error(`Unexpected clip result: ${result.status}.`);
        }
    },
};

export const commands = { clip };
