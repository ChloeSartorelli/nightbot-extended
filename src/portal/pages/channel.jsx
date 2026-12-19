import { Form, errorSummary, fieldAttributes, fieldError, fieldErrorMessage } from './layout.jsx';
import { communityPage } from './community-tabs.jsx';
import {
    MAX_LOGIN_LENGTH,
    TWITCH_LOGIN_PATTERN,
    displayNameFromUser,
    fetchTwitchUsers,
    getAppAccessToken,
    getProvider,
    isValidProviderId,
    twitchUserByLoginUrl,
} from '../auth/providers.js';
import { NotFoundError } from '../errors.js';
import { redirectWithError, setFlash } from '../flash.js';
import { readForm } from '../http.js';
import { channelChangeStatements } from '../../features/clip/store.js';
import { logFailure } from '../../log.js';
import { clearTwitchChannel, getTwitchChannel, setTwitchChannel } from '../store/communities.js';

const INPUT_ID = 'twitch-channel';
const INPUT_LABEL = 'Twitch channel name';
const HINT_ID = 'twitch-channel-hint';
// One more than a login, for a leading "@".
const INPUT_MAX_LENGTH = MAX_LOGIN_LENGTH + 1;
const TWITCH_FAILED_MESSAGE = 'Twitch did not answer. Try again.';

export function channelUrl(community) {
    return `/c/${community.id}/channel`;
}

// GET /c/:community/channel
// `errors` are the field errors of the form. `typed` is the text that the user typed.
export async function showChannel(c, { errors = [], typed = null, status = 200 } = {}) {
    const community = c.get('community');
    const channel = await getTwitchChannel(c.env.DB, community.id);
    return communityPage(c, 'channel', (
        <>
            <p>{channel ? `This community's Twitch channel is ${channel.name}.` : 'No Twitch channel is set.'}</p>
            <Form class="stacked" method="post" action={channelUrl(community)}>
                {errorSummary(errors)}
                <label>
                    {INPUT_LABEL}
                    <input
                        name="channel"
                        value={typed ?? channel?.name ?? ''}
                        required
                        maxlength={INPUT_MAX_LENGTH}
                        autocomplete="off"
                        {...fieldAttributes(errors, INPUT_ID, HINT_ID)}
                    />
                </label>
                <p class="muted" id={HINT_ID}>The name in the channel's twitch.tv address.</p>
                {fieldErrorMessage(errors, INPUT_ID)}
                <p class="muted">Changing or removing the channel deletes the clips saved for the old channel.</p>
                <button type="submit">Save</button>
            </Form>
            {channel ? (
                <Form method="post" action={`${channelUrl(community)}/remove`}>
                    <button type="submit" class="secondary">Remove Twitch channel</button>
                </Form>
            ) : null}
        </>
    ), status);
}

// Trims the text and removes one leading "@".
function cleanLogin(value) {
    const text = String(value ?? '').trim();
    return text.startsWith('@') ? text.slice(1) : text;
}

// Returns { id, name } for the Twitch channel with this login, or null if there is none.
// Throws if Twitch does not give a usable answer.
async function lookupChannel(provider, login) {
    const accessToken = await getAppAccessToken(provider);
    const users = await fetchTwitchUsers(provider, accessToken, twitchUserByLoginUrl(login));
    const user = users[0];
    if (user === undefined) {
        return null;
    }
    const name = displayNameFromUser('twitch', user);
    if (!isValidProviderId(user.id) || name === '') {
        throw new Error('Twitch users answer has no usable user.');
    }
    return { id: user.id, name };
}

async function rejectInput(c, typed, message) {
    return showChannel(c, { errors: [fieldError(INPUT_ID, INPUT_LABEL, message)], typed, status: 400 });
}

// POST /c/:community/channel
export async function saveChannel(c) {
    const community = c.get('community');
    const form = await readForm(c);
    const typed = form.get('channel') ?? '';
    const login = cleanLogin(typed);
    if (!TWITCH_LOGIN_PATTERN.test(login)) {
        return rejectInput(c, typed, 'Use 1 to 25 letters, digits, or underscores.');
    }
    const provider = getProvider(c.env, 'twitch');
    if (!provider) {
        return redirectWithError(c, channelUrl(community), TWITCH_FAILED_MESSAGE);
    }

    let channel;
    try {
        channel = await lookupChannel(provider, login);
    } catch (error) {
        logFailure('Twitch channel lookup failed', error);
        return redirectWithError(c, channelUrl(community), TWITCH_FAILED_MESSAGE);
    }
    if (channel === null) {
        return rejectInput(c, typed, 'There is no Twitch channel with that name.');
    }

    const previous = await getTwitchChannel(c.env.DB, community.id);
    // `previous` is read before the update. If another request changes the channel at the same moment,
    // the old channel's clips can stay. The window is very small, and this is accepted.
    // The saved clips belong to the old channel, so a new channel deletes them in the same batch.
    const isNewChannel = previous?.id !== channel.id;
    const result = await setTwitchChannel(
        c.env.DB,
        community.id,
        channel,
        isNewChannel ? channelChangeStatements(c.env.DB, community.id, channel.id) : []
    );
    if (result.status === 'taken') {
        return rejectInput(c, typed, `That channel already belongs to the community ${result.takenBy.name}.`);
    }
    if (result.status === 'notFound') {
        // The community was deleted after openCommunity ran.
        throw new NotFoundError();
    }
    setFlash(c, 'success', `Twitch channel set to ${channel.name}.`);
    return c.redirect(channelUrl(community), 303);
}

// POST /c/:community/channel/remove
export async function removeChannel(c) {
    const community = c.get('community');
    await clearTwitchChannel(c.env.DB, community.id, channelChangeStatements(c.env.DB, community.id, null));
    setFlash(c, 'success', 'Twitch channel removed.');
    return c.redirect(channelUrl(community), 303);
}
