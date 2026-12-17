import {
    Form,
    fieldError,
    notFoundPage,
    rowContext,
    table,
} from './layout.jsx';
import { featureSetupUrl, featureUsageUrl } from './feature-help.jsx';
import { communityPage } from './community-tabs.jsx';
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
    const community = c.get('community');
    const features = Object.values(c.get('features'));
    const enabledIds = await listEnabledFeatureIds(c.env.DB, community.id);
    const canManage = can(c.get('access'), 'manageFeatures', { communityId: community.id });

    // Every feature gets Setup and Usage links. Only an enabled feature with portal pages gets Manage.
    const rows = features.map((feature) => {
        const enabled = enabledIds.has(feature.id);
        const checkboxId = `feature-${feature.id}`;
        return (
            <tr>
                <td><label for={checkboxId}>{feature.label}</label></td>
                <td><input id={checkboxId} type="checkbox" name="feature" value={feature.id} checked={enabled} disabled={!canManage} /></td>
                <td>
                    <div class="link-buttons">
                        {enabled && feature.portal
                            ? <a class="button secondary small" href={`/c/${community.id}/${feature.id}`}>Manage{rowContext(feature.label)}</a>
                            : null}
                        <a class="button secondary small" href={featureSetupUrl(community.id, feature.id)}>Setup{rowContext(feature.label)}</a>
                        <a class="button secondary small" href={featureUsageUrl(community.id, feature.id)}>Usage{rowContext(feature.label)}</a>
                    </div>
                </td>
            </tr>
        );
    });
    if (rows.length === 0) {
        return communityPage(c, 'features', <p class="muted">No features yet.</p>);
    }
    const list = table(['Feature', 'On', 'Pages'], rows);
    const content = canManage
        ? <Form method="post" action={`/c/${community.id}/features`}>{list}<button type="submit">Save</button></Form>
        : <>{list}<p class="muted">Only admins and system owners can turn features on or off.</p></>;
    return communityPage(c, 'features', content);
}

const CONFIRM_ROTATE_ID = 'confirm-rotate';
const ROTATE_DIALOG_ID = 'rotate-dialog';

// GET /c/:community/secret
export async function showSecret(c) {
    return renderSecret(c);
}

// `notice` is shown above the text, for example a new secret.
// `errors` are the field errors of the rotate dialog. `typed` is the text that the user typed in it.
function renderSecret(c, { notice = null, errors = [], typed = '', status = 200 } = {}) {
    const community = c.get('community');
    return communityPage(c, 'secret', (
        <>
            {notice}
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
        return renderSecret(c, { errors: [fieldError(CONFIRM_ROTATE_ID, confirmLabel(community.name), message)], typed, status: 400 });
    }
    const result = await rotateSecret(c.env.DB, community.id);
    if (!result) {
        // The community was deleted after openCommunity ran.
        throw new NotFoundError();
    }
    flashNow(c, 'success', `Secret for "${community.id}" rotated.`);
    return renderSecret(c, { notice: secretNotice(c, `New secret for "${community.id}"`, result.secret) });
}
