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
import { can, requirePermission } from '../../portal/permissions.js';
import { setFlash } from '../../portal/flash.js';
import { readForm } from '../../portal/http.js';
import { getTwitchChannel } from '../../portal/store/communities.js';
import { logFailure } from '../../log.js';
import { CLIP_ACCOUNT_URL } from './connect.js';
import {
    CLIP_RETENTION_HOURS,
    MAX_DURATION,
    MIN_DURATION,
    getClipAccessToken,
    getClipAccount,
    getClipProvider,
    getClipSettings,
    listRecentClips,
    saveClipSettings,
} from './store.js';
import { getClips } from './twitch.js';

const clipUrl = (communityId) => `/c/${communityId}/clip`;

const LENGTH_INPUT_ID = 'clip-length';
const LENGTH_LABEL = `Clip length in seconds (${MIN_DURATION} to ${MAX_DURATION})`;
const RECENT_CLIPS_HEADING_ID = 'recent-clips';
const NO_CLIPS = <p>No clips in the last {CLIP_RETENTION_HOURS} hours.</p>;
const TITLES_INPUT_ID = 'clip-viewer-titles';
const TITLES_HINT_ID = 'clip-viewer-titles-hint';
const TITLES_LABEL = 'Let viewers set the clip title';
const EDIT_NOTE = 'Only the channel owner, its Twitch editors, and the account that made a clip can change it on Twitch.';
// Why the clip list is not shown. The keys are the `unavailable` reasons of getClipAccessToken(), and `twitch`.
const LIST_MESSAGES = {
    twitch: 'Twitch did not answer, so the clip list is not shown.',
    noAccount: 'No Twitch account is connected, so the clip list is not shown.',
    reconnect: 'The Twitch account must be connected again, so the clip list is not shown.',
    setup: 'The setup is not finished, so the clip list is not shown.',
};

// The problem banners. A banner is the cause of the problem, then what to do.
// The broken account is a problem of the whole site, so only a system owner can fix it.
function brokenBanner(canManageAccount) {
    return (
        <p class="banner">
            The Twitch account for clips must be connected again. Until then, !clip does not work.{' '}
            {canManageAccount
                ? <>Remove it, then connect it again, on the <a href={CLIP_ACCOUNT_URL}>Clips account page</a>.</>
                : 'Ask a system owner to connect it again.'}
        </p>
    );
}

function forbiddenBanner() {
    return (
        <p class="banner">
            Twitch refused the last clip of this channel. The channel may have turned clips off or limited them to
            followers or subscribers, or the Twitch account for clips may be banned or timed out in the channel.
            Check the channel's clip settings on Twitch and the account's status in the channel.
        </p>
    );
}

// Adds the Clips page. The portal mounts it at /c/:community/clip. Routes:
//   GET  /          the page
//   POST /settings  save the clip length and the title setting
// While Clips is off, the page is read-only. The Twitch account is set on the site-wide Clips account page
// (see account-page.jsx).
export function portal(app) {
    const manage = requirePermission('manageFeatures', (c) => ({ communityId: c.get('community').id }));
    app.get('/', (c) => showClips(c));
    app.post('/settings', manage, saveSettings);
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

// A row of the clip table. The URLs of `twitchClip` are safe to use (see getClips()), and so is the stored edit link.
// The edit link is a plain link. Twitch checks who is signed in, so it is safe to show to everyone.
// A row with no edit link has no link. While Clips is off (`isOn` is false), the row has no Edit cell.
function clipRow(stored, twitchClip, isOn) {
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
            {isOn ? (
                <td class="actions">
                    {stored.editUrl ? <a href={stored.editUrl}>Edit on Twitch{rowContext(context)}</a> : null}
                </td>
            ) : null}
        </tr>
    );
}

// Gets the clips from Twitch. Returns { clips } or { message } (why the list cannot be shown).
async function fetchTwitchClips(c, stored) {
    try {
        const token = await getClipAccessToken(c.env);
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
async function recentClips(c, communityId, isOn) {
    const stored = await listRecentClips(c.env.DB, communityId);
    if (stored.length === 0) {
        return NO_CLIPS;
    }
    const { clips: twitchClips, message } = await fetchTwitchClips(c, stored);
    if (message) {
        return <p>{message}</p>;
    }

    const rows = [];
    for (const clip of stored) {
        const twitchClip = twitchClips.find((candidate) => candidate.id === clip.clipId);
        if (twitchClip) {
            rows.push(clipRow(clip, twitchClip, isOn));
        }
    }
    if (rows.length === 0) {
        return NO_CLIPS;
    }
    const headings = ['Thumbnail', 'Name', 'When', 'Requested by', 'Links'];
    return (
        <>
            {table(isOn ? [...headings, 'Edit'] : headings, rows, RECENT_CLIPS_HEADING_ID)}
            {isOn ? <p class="muted">{EDIT_NOTE}</p> : null}
        </>
    );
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

function accountSection(c, account) {
    const isOwner = can(c.get('access'), 'manageClipAccount');
    const accountLink = <a href={CLIP_ACCOUNT_URL}>Clips account page</a>;
    if (account) {
        return (
            <p>
                Clips are made by the Twitch account <strong>{account.displayName}</strong>.
                {isOwner ? <> A system owner can change it on the {accountLink}.</> : null}
            </p>
        );
    }
    return (
        <p>
            No Twitch account is connected for clips.{' '}
            {isOwner ? <>Connect one on the {accountLink}.</> : 'A system owner must connect one.'}
        </p>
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
                The title shows on Twitch under the bot account. Twitch checks titles with AutoMod.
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
    const [settings, account, channel] = await Promise.all([
        getClipSettings(c.env.DB, community.id),
        getClipAccount(c.env.DB),
        getTwitchChannel(c.env.DB, community.id),
    ]);
    const canManageAccount = can(c.get('access'), 'manageClipAccount');
    return page(c, 'Clips', (
        <>
            {breadcrumbs([{ text: community.name, href: `/c/${community.id}` }, { text: 'Clips' }])}
            <h1>Clips</h1>
            {state.isOn ? null : featureOffBanner(c, c.get('feature'))}
            <p>{featureHelpLinks(community.id, c.get('feature'))}</p>
            {account?.broken ? brokenBanner(canManageAccount) : null}
            {settings.forbidden ? forbiddenBanner() : null}
            <h2>Twitch channel</h2>
            {channelSection(c, community, channel)}
            <h2>Twitch account</h2>
            {accountSection(c, account)}
            <h2>Clip settings</h2>
            {settingsSection(community, settings, state, { errors, typed, typedViewerTitles })}
            {account ? (
                <>
                    <h2 id={RECENT_CLIPS_HEADING_ID}>Recent clips</h2>
                    {await recentClips(c, community.id, state.isOn)}
                </>
            ) : null}
        </>
    ), status);
}
