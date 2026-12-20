// Portal page for clips: /c/<community>/clip
import {
    Form,
    breadcrumbs,
    errorSummary,
    fieldAttributes,
    fieldError,
    fieldErrorMessage,
    page,
    rowContext,
    table,
} from '../../portal/pages/layout.jsx';
import { channelUrl } from '../../portal/pages/channel.jsx';
import { featureHelpLinks, featureOffBanner } from '../../portal/pages/feature-help.jsx';
import { tooltipButton } from '../../portal/pages/tooltip.jsx';
import { startClipConnect } from '../../portal/auth/routes.jsx';
import { can, requirePermission } from '../../portal/permissions.js';
import { redirectWithError, setFlash } from '../../portal/flash.js';
import { readForm } from '../../portal/http.js';
import { getTwitchChannel } from '../../portal/store/communities.js';
import { logFailure } from '../../log.js';
import { isFromPortal } from '../../portal/auth/fetch-site.js';
import { ALREADY_CONNECTED_MESSAGE, clipUrl } from './connect.js';
import {
    CLIP_RETENTION_HOURS,
    MAX_DURATION,
    MIN_DURATION,
    getClipAccessToken,
    getClipProvider,
    getClipSettings,
    listRecentClips,
    removeClipAccount,
    saveClipSettings,
} from './store.js';
import { getClips } from './twitch.js';

const LENGTH_INPUT_ID = 'clip-length';
const LENGTH_LABEL = `Clip length in seconds (${MIN_DURATION} to ${MAX_DURATION})`;
const RECENT_CLIPS_HEADING_ID = 'recent-clips';
const NO_CLIPS = <p>No clips in the last {CLIP_RETENTION_HOURS} hours.</p>;
const TITLES_INPUT_ID = 'clip-viewer-titles';
const TITLES_HINT_ID = 'clip-viewer-titles-hint';
const TITLES_LABEL = 'Let viewers set the clip title';
const WARNING_ID = 'add-login-warning';
const SETUP_MESSAGE = 'A system owner must finish the setup first, including TOKEN_ENCRYPTION_KEY (setup step g).';
// Why the clip list is not shown. The keys are the `unavailable` reasons of getClipAccessToken(), and `twitch`.
const LIST_MESSAGES = {
    twitch: 'Twitch did not answer, so the clip list is not shown.',
    noAccount: 'No Twitch account is connected, so the clip list is not shown.',
    reconnect: 'The Twitch account must be connected again, so the clip list is not shown.',
    setup: 'The setup is not finished, so the clip list is not shown.',
};

// The problem banners. A banner is the cause of the problem, then what to do. The action depends on
// whether Clips is on, because an account cannot be connected while Clips is off.
const PROBLEM_CAUSES = {
    token: 'The Twitch account for clips must be connected again. Until then, !clip does not work.',
    forbidden: 'Twitch refused the last clip. The channel may have turned clips off or limited them to followers or subscribers, or the connected account may be banned or timed out in the channel.',
};
const PROBLEM_ACTIONS_ON = {
    token: 'Remove the account, then connect it again.',
    forbidden: "Check the channel's clip settings on Twitch and the account's status in the channel, or remove the account and connect a different one.",
};
const PROBLEM_ACTION_OFF = 'Remove the account. You can connect an account again after Clips is turned on.';
// REMOVED_MESSAGE and LOGIN_STAYS_MESSAGE can show together. A flash message is cut at FLASH_MAX_LENGTH
// characters (src/portal/flash.js). Keep the two messages together under that length.
const REMOVED_MESSAGE = 'Account and clips removed. To be sure it has no access, also disconnect the app in Twitch Connections settings.';
const LOGIN_STAYS_MESSAGE = ' The Twitch login on your portal account stays. You can unlink it on the Account page.';

function problemBanner(problem, isOn) {
    const action = isOn ? PROBLEM_ACTIONS_ON[problem] : PROBLEM_ACTION_OFF;
    return <p class="banner">{PROBLEM_CAUSES[problem]} {action}</p>;
}

// True if the Twitch account is a login of the signed-in user.
function isLoginOfUser(c, twitchUserId) {
    return (c.get('user').logins ?? []).some((login) => (
        login.provider === 'twitch' && login.providerUserId === twitchUserId
    ));
}

// Adds the Clips page. The portal mounts it at /c/:community/clip. Routes:
//   GET  /                     the page
//   POST /settings             save the clip length and the title setting
//   GET  /connect              start connecting a Twitch account
//   GET  /connect-and-login    the same, and also add the account as a login of the user
//   POST /remove               remove the connected account and its saved clips
// While Clips is off, the page is read-only and the remove route still works (see `availableWhenOff` in index.js).
export function portal(app) {
    const manage = requirePermission('manageFeatures', (c) => ({ communityId: c.get('community').id }));
    app.get('/', (c) => showClips(c));
    app.post('/settings', manage, saveSettings);
    app.get('/connect', manage, (c) => connect(c, false));
    app.get('/connect-and-login', manage, (c) => connect(c, true));
    app.post('/remove', manage, removeAccount);
}

// An unchecked checkbox sends nothing, so a missing `viewerTitles` field means the box is off.
async function saveSettings(c) {
    const community = c.get('community');
    const form = await readForm(c);
    const typed = form.get('duration') ?? '';
    const viewerTitles = form.has('viewerTitles');
    const result = await saveClipSettings(c.env.DB, community.id, { duration: typed, viewerTitles });
    if (result.error) {
        const errors = [fieldError(LENGTH_INPUT_ID, LENGTH_LABEL, result.error)];
        return showClips(c, { errors, typed, typedViewerTitles: viewerTitles, status: 400 });
    }
    const titles = viewerTitles ? 'Viewers can set the clip title.' : 'Viewers cannot set the clip title.';
    setFlash(c, 'success', `Clips are now ${result.duration} seconds long. ${titles}`);
    return c.redirect(clipUrl(community.id), 303);
}

async function connect(c, addLogin) {
    const community = c.get('community');
    const back = clipUrl(community.id);
    if (!isFromPortal(c)) {
        return redirectWithError(c, back, 'Use the buttons on this page to connect a Twitch account.');
    }
    if (!getClipProvider(c.env)) {
        return redirectWithError(c, back, SETUP_MESSAGE);
    }
    if ((await getClipSettings(c.env.DB, community.id)).account) {
        return redirectWithError(c, back, ALREADY_CONNECTED_MESSAGE);
    }
    return startClipConnect(c, { communityId: community.id, addLogin });
}

async function removeAccount(c) {
    const community = c.get('community');
    const { account } = await getClipSettings(c.env.DB, community.id);
    await removeClipAccount(c.env, community.id);
    // The login of the user stays, so say so when the removed account is also a login.
    const loginStays = account !== null && isLoginOfUser(c, account.twitchUserId);
    setFlash(c, 'success', loginStays ? `${REMOVED_MESSAGE}${LOGIN_STAYS_MESSAGE}` : REMOVED_MESSAGE);
    return c.redirect(clipUrl(community.id), 303);
}

// A greyed Edit button with a tooltip that says why Edit is not available.
// It uses aria-disabled and not disabled, so that it can take focus and show the tooltip.
function greyedEditButton(text, context) {
    return tooltipButton({
        buttonClass: 'button secondary small tip-button',
        text,
        'aria-disabled': 'true',
        children: <>Edit{rowContext(context)}</>,
    });
}

// The Edit button of a clip. `context` is the text for screen readers (see rowContext()).
function editCell(stored, account, canEdit, context) {
    if (canEdit && stored.editUrl) {
        return <a class="button secondary small" href={stored.editUrl}>Edit{rowContext(context)}</a>;
    }
    if (canEdit) {
        return greyedEditButton('This clip has no edit link.', context);
    }
    return greyedEditButton(`Only ${account.displayName} can edit this clip.`, context);
}

// A row of the clip table. The URLs of `twitchClip` are safe to use (see getClips()).
// While Clips is off (`isOn` is false), the row has no Edit cell.
function clipRow(stored, twitchClip, account, canEdit, isOn) {
    const name = twitchClip.title || stored.title || '(no name)';
    const context = `clip ${name}`;
    return (
        <tr>
            <td>{twitchClip.thumbnailUrl ? <img src={twitchClip.thumbnailUrl} alt="" width="120" /> : null}</td>
            <td class="wrap">{name}</td>
            <td>{stored.createdAt.slice(0, 16)} UTC</td>
            <td class="wrap">{stored.requestedBy}</td>
            <td class="actions">
                {twitchClip.watchUrl ? <a href={twitchClip.watchUrl}>Watch{rowContext(context)}</a> : null}
                {twitchClip.watchUrl && twitchClip.vodUrl ? <span aria-hidden="true"> · </span> : null}
                {twitchClip.vodUrl ? <a href={twitchClip.vodUrl}>Past broadcast{rowContext(context)}</a> : null}
            </td>
            {isOn ? <td class="actions">{editCell(stored, account, canEdit, context)}</td> : null}
        </tr>
    );
}

// Gets the clips from Twitch. Returns { clips } or { message } (why the list cannot be shown).
async function fetchTwitchClips(c, communityId, stored) {
    try {
        const token = await getClipAccessToken(c.env, communityId);
        if (token.unavailable) {
            return { message: LIST_MESSAGES[token.unavailable] };
        }
        return { clips: await getClips(getClipProvider(c.env), token.accessToken, stored.map((clip) => clip.clipId)) };
    } catch (error) {
        logFailure('Clip list failed', error);
        return { message: LIST_MESSAGES.twitch };
    }
}

// The recent clips as a table, or a message. One Get Clips request covers the newest 100.
async function recentClips(c, communityId, settings, isOn) {
    const stored = await listRecentClips(c.env.DB, communityId);
    if (stored.length === 0) {
        return NO_CLIPS;
    }
    const { clips: twitchClips, message } = await fetchTwitchClips(c, communityId, stored);
    if (message) {
        return <p>{message}</p>;
    }

    const account = settings.account;
    const canEdit = isLoginOfUser(c, account.twitchUserId);
    const rows = [];
    for (const clip of stored) {
        const twitchClip = twitchClips.find((candidate) => candidate.id === clip.clipId);
        if (twitchClip) {
            rows.push(clipRow(clip, twitchClip, account, canEdit, isOn));
        }
    }
    if (rows.length === 0) {
        return NO_CLIPS;
    }
    const headings = ['Thumbnail', 'Name', 'When', 'Requested by', 'Links'];
    return table(isOn ? [...headings, 'Edit'] : headings, rows, RECENT_CLIPS_HEADING_ID);
}

function channelSection(c, community, channel) {
    if (channel) {
        return <p>Clips are made from the Twitch channel <strong>{channel.name}</strong>.</p>;
    }
    const isOwner = can(c.get('access'), 'setTwitchChannel');
    return (
        <p>
            No Twitch channel is set. A system owner must set it on the{' '}
            {isOwner ? <a href={channelUrl(community)}>Twitch channel tab</a> : 'Twitch channel tab'}.
        </p>
    );
}

// The buttons that connect an account. They show only when no account is connected.
function connectControls(base) {
    return (
        <>
            <p class="buttons">
                <a class="button" href={`${base}/connect`} hx-boost="false">Connect with Twitch</a>
            </p>
            <p class="muted" id={WARNING_ID}>
                This also adds the Twitch account as a login to your portal account, so you can edit clip titles.
                That Twitch account can then sign in to this portal as you. Use it only for an account that you control.
            </p>
            <p class="buttons">
                <a class="button secondary" href={`${base}/connect-and-login`} hx-boost="false" aria-describedby={WARNING_ID}>
                    Connect and add as my login
                </a>
            </p>
            <p class="muted">
                Twitch connects the account that is signed in on twitch.tv. To use another account, sign out of twitch.tv first.
            </p>
        </>
    );
}

// Lets a system owner make a TOKEN_ENCRYPTION_KEY in the browser (see src/client/make-key.js).
// The button and the key field start hidden, so without JavaScript only the text shows.
function keyMaker() {
    return (
        <div class="key-maker" data-key-maker>
            <p>
                Make a key with <code>openssl rand -base64 32</code> or with the button. Then set it as the Worker secret TOKEN_ENCRYPTION_KEY.
                The portal does not keep the key, so keep a copy somewhere safe, apart from your database backups.
            </p>
            <button type="button" class="secondary" data-make-key hidden>Make a key</button>
            <div data-key-result hidden>
                <label>
                    New key
                    <input type="text" readonly data-key-input autocomplete="off" spellcheck="false" />
                </label>
                <button type="button" class="secondary" data-copy-key>Copy key</button>
            </div>
            <p class="visually-hidden" role="status" aria-live="polite" data-key-status></p>
        </div>
    );
}

function accountControls(c, community, account, { isOn }) {
    if (account) {
        return (
            <Form method="post" action={`${clipUrl(community.id)}/remove`}>
                <button type="submit" class="secondary">Remove account</button>
            </Form>
        );
    }
    if (!isOn) {
        return null;
    }
    if (!getClipProvider(c.env)) {
        return (
            <>
                <p>{SETUP_MESSAGE}</p>
                {!c.env.TOKEN_ENCRYPTION_KEY && can(c.get('access'), 'makeEncryptionKey') ? keyMaker() : null}
            </>
        );
    }
    return connectControls(clipUrl(community.id));
}

function accountSection(c, community, account, state) {
    const { canManage } = state;
    return (
        <>
            <p>{account ? <>Clips are made by the Twitch account <strong>{account.displayName}</strong>.</> : 'No Twitch account is connected for clips.'}</p>
            {canManage ? accountControls(c, community, account, state) : null}
        </>
    );
}

function settingsSection(community, settings, { canManage, isOn }, { errors, typed, typedViewerTitles }) {
    if (!canManage || !isOn) {
        return (
            <>
                <p>Clips are {settings.duration} seconds long.</p>
                <p>Viewers {settings.viewerTitles ? 'can' : 'cannot'} set the clip title.</p>
            </>
        );
    }
    return (
        <Form class="stacked" method="post" action={`${clipUrl(community.id)}/settings`}>
            {errorSummary(errors)}
            <label>
                {LENGTH_LABEL}
                <input
                    type="number"
                    name="duration"
                    min={MIN_DURATION}
                    max={MAX_DURATION}
                    step="1"
                    value={typed ?? String(settings.duration)}
                    required
                    {...fieldAttributes(errors, LENGTH_INPUT_ID)}
                />
            </label>
            {fieldErrorMessage(errors, LENGTH_INPUT_ID)}
            <label class="check">
                <input
                    type="checkbox"
                    id={TITLES_INPUT_ID}
                    name="viewerTitles"
                    checked={typedViewerTitles ?? settings.viewerTitles}
                    aria-describedby={TITLES_HINT_ID}
                />
                {TITLES_LABEL}
            </label>
            <p class="muted" id={TITLES_HINT_ID}>
                The title shows on Twitch under the connected account. Twitch checks titles with AutoMod.
            </p>
            <button type="submit">Save</button>
        </Form>
    );
}

// `errors`, `typed`, and `typedViewerTitles` are the field errors and the values of the settings form after a refused save.
async function showClips(c, { errors = [], typed = null, typedViewerTitles = null, status = 200 } = {}) {
    const community = c.get('community');
    const state = {
        canManage: can(c.get('access'), 'manageFeatures', { communityId: community.id }),
        isOn: c.get('featureIsOn'),
    };
    const [settings, channel] = await Promise.all([
        getClipSettings(c.env.DB, community.id),
        getTwitchChannel(c.env.DB, community.id),
    ]);
    const canRemove = state.canManage && settings.account !== null;
    return page(c, 'Clips', (
        <>
            {breadcrumbs([{ text: community.name, href: `/c/${community.id}` }, { text: 'Clips' }])}
            <h1>Clips</h1>
            {state.isOn ? null : featureOffBanner(c, c.get('feature'), canRemove ? 'You can still remove the Twitch account.' : null)}
            <p>{featureHelpLinks(community.id, c.get('feature'))}</p>
            {settings.problem ? problemBanner(settings.problem, state.isOn) : null}
            <h2>Twitch channel</h2>
            {channelSection(c, community, channel)}
            <h2>Twitch account</h2>
            {accountSection(c, community, settings.account, state)}
            <h2>Clip settings</h2>
            {settingsSection(community, settings, state, { errors, typed, typedViewerTitles })}
            {settings.account ? (
                <>
                    <h2 id={RECENT_CLIPS_HEADING_ID}>Recent clips</h2>
                    {await recentClips(c, community.id, settings, state.isOn)}
                </>
            ) : null}
        </>
    ), status);
}
