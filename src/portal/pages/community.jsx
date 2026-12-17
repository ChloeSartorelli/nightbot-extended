import {
    Form,
    fieldError,
    notFoundPage,
    page,
    rowContext,
} from './layout.jsx';
import { confirmDialog, confirmLabel, confirmOpener } from './confirm-dialog.jsx';
import { can } from '../permissions.js';
import { flashNow, setFlash } from '../flash.js';
import { NotFoundError } from '../errors.js';
import { secretNotice } from './secret-ui.jsx';
import { readForm, readFormValues } from '../http.js';
import { cleanName, getCommunity, rotateSecret } from '../store/communities.js';
import { listEnabledFeatureIds, saveEnabledFeatures } from '../../features/settings.js';

// Middleware for every route under /c/:community. It runs after the sign-in check.
// It sets the `community` variable ({ id, name }) for the routes that follow.
// A community the user cannot open looks the same as one that does not exist.
export async function openCommunity(c, next) {
    const community = await getCommunity(c.env.DB, c.req.param('community'));
    if (!community || !can(c.get('access'), 'editCommunity', { communityId: community.id })) {
        return notFoundPage(c);
    }
    c.set('community', community);
    await next();
}

// GET /c/:community
export async function showCommunity(c) {
    return renderCommunity(c);
}

const CONFIRM_ROTATE_ID = 'confirm-rotate';
const ROTATE_DIALOG_ID = 'rotate-dialog';

// `notice` is shown above the page content, for example a new secret.
// `errors` are the field errors of the rotate dialog. `typed` is the text that the user typed in it.
async function renderCommunity(c, { notice = null, errors = [], typed = '', status = 200 } = {}) {
    const community = c.get('community');
    const features = Object.values(c.get('features'));
    const enabledIds = await listEnabledFeatureIds(c.env.DB, community.id);
    const canManage = can(c.get('access'), 'manageFeatures', { communityId: community.id });

    // One checkbox per feature. Every feature gets Setup and Usage links.
    // Only an enabled feature with portal pages gets an Open link.
    const items = features.map((feature) => {
        const enabled = enabledIds.has(feature.id);
        return (
            <li>
                <label class="check">
                    <input type="checkbox" name="feature" value={feature.id} checked={enabled} disabled={!canManage} />
                    {feature.label}
                </label>
                {' '}<a href={`/c/${community.id}/features/${feature.id}/setup`}>Setup{rowContext(feature.label)}</a>
                {' '}<a href={`/c/${community.id}/features/${feature.id}/usage`}>Usage{rowContext(feature.label)}</a>
                {enabled && feature.portal ? <>{' '}<a href={`/c/${community.id}/${feature.id}`}>Open{rowContext(feature.label)}</a></> : null}
            </li>
        );
    });
    const list = <ul class="plain features">{items}</ul>;
    const featureSection = canManage
        ? <Form method="post" action={`/c/${community.id}/features`}>{list}<button type="submit">Save</button></Form>
        : <>{list}<p class="muted">Only admins and system owners can turn features on or off.</p></>;

    const people = can(c.get('access'), 'viewPeople', { communityId: community.id })
        ? <p><a href={`/c/${community.id}/people`}>People</a></p>
        : null;
    const secretSection = can(c.get('access'), 'rotateSecret', { communityId: community.id })
        ? (
            <>
                <h2>Secret</h2>
                <p>The new secret is shown once. Update the Nightbot base commands with it.</p>
                {confirmOpener({ dialogId: ROTATE_DIALOG_ID, label: 'Rotate secret', class: 'secondary' })}
                {confirmDialog({
                    dialogId: ROTATE_DIALOG_ID,
                    inputId: CONFIRM_ROTATE_ID,
                    name: community.name,
                    heading: `Rotate the secret of ${community.name}`,
                    description: 'The old secret stops working straight away. The new secret is shown once.',
                    action: `/c/${community.id}/secret/rotate`,
                    submitLabel: 'Rotate secret',
                    errors,
                    typed,
                })}
            </>
        )
        : null;
    return page(c, community.name, (
        <>
            <h1>{community.name}</h1>
            {notice}
            {items.length > 0 ? <><h2>Features</h2>{featureSection}</> : <p class="muted">No features yet.</p>}
            {people}
            {secretSection}
        </>
    ), status);
}

// POST /c/:community/features
// Turns each registered feature on if its checkbox was ticked, and off if not.
export async function saveFeatures(c) {
    const community = c.get('community');
    const ticked = new Set(await readFormValues(c, 'feature'));
    await saveEnabledFeatures(c.env.DB, community.id, Object.keys(c.get('features')), ticked);
    setFlash(c, 'success', 'Features saved.');
    return c.redirect(`/c/${community.id}`, 303);
}

// POST /c/:community/secret/rotate
export async function rotateSecretAction(c) {
    const community = c.get('community');
    const form = await readForm(c);
    const typed = form.get('confirm') ?? '';
    if (cleanName(typed) !== community.name) {
        const message = `To rotate the secret, type the community name exactly: ${community.name}`;
        return renderCommunity(c, { errors: [fieldError(CONFIRM_ROTATE_ID, confirmLabel(community.name), message)], typed, status: 400 });
    }
    const result = await rotateSecret(c.env.DB, community.id);
    if (!result) {
        // The community was deleted after openCommunity ran.
        throw new NotFoundError();
    }
    flashNow(c, 'success', `Secret for "${community.id}" rotated.`);
    return renderCommunity(c, { notice: secretNotice(c, `New secret for "${community.id}"`, result.secret) });
}
