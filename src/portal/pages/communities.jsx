import {
    Form,
    errorSummary,
    fieldAttributes,
    fieldError,
    fieldErrorMessage,
    page,
    rowContext,
    table,
} from './layout.jsx';
import { confirmDialog, confirmLabel, confirmOpener } from './confirm-dialog.jsx';
import { flashNow, setFlash } from '../flash.js';
import { NotFoundError } from '../errors.js';
import { readForm } from '../http.js';
import { secretNotice } from './secret-ui.jsx';
import { revokeClipTokens } from '../../features/clip/store.js';
import {
    MAX_NAME_LENGTH,
    cleanName,
    createCommunity,
    deleteCommunity,
    getCommunity,
    listCommunities,
    renameCommunity,
} from '../store/communities.js';

// The portal has checked the manageCommunities permission of these routes (see index.js).

// The name field of the create form. `label` is shown on the form and in the error summary.
const CREATE_NAME = { inputId: 'create-name', label: 'Name' };

// Input ids in a row include the community id, so that they are unique on the page.
const renameInputId = (id) => `rename-${id}`;
const confirmInputId = (id) => `confirm-${id}`;
const deleteDialogId = (id) => `delete-dialog-${id}`;

// The name of the rename input. It has no visible label, so the name is for screen readers.
const renameLabel = (community) => `New name for ${community.name}`;

// Returns the community in the path. Throws NotFoundError when there is none.
async function loadCommunity(c) {
    const community = await getCommunity(c.env.DB, c.req.param('id'));
    if (!community) {
        throw new NotFoundError();
    }
    return community;
}

// GET /communities
export async function showCommunities(c) {
    return renderCommunities(c);
}

// `renameErrors` and `deleteErrors` are the field errors of the row forms. `input` maps an input id to the text the user typed.
function communityRow(community, renameErrors, deleteErrors, input) {
    const { id, name } = community;
    const renameId = renameInputId(id);
    const confirmId = confirmInputId(id);
    return (
        <tr>
            <td><a href={`/c/${id}`}>{name}</a><br /><span class="muted">{id}</span></td>
            <td>
                <Form method="post" action={`/communities/${id}/rename`}>
                    <input
                        name="name"
                        value={input[renameId] ?? name}
                        required
                        maxlength={MAX_NAME_LENGTH}
                        aria-label={renameLabel(community)}
                        {...fieldAttributes(renameErrors, renameId)}
                    />{' '}
                    <button type="submit" class="secondary">Rename{rowContext(name)}</button>
                    {fieldErrorMessage(renameErrors, renameId)}
                </Form>
                {confirmOpener({ dialogId: deleteDialogId(id), label: 'Delete', context: name, class: 'danger' })}
                {confirmDialog({
                    dialogId: deleteDialogId(id),
                    inputId: confirmId,
                    name,
                    heading: `Delete ${name}`,
                    description: 'This deletes the community with its quotes, feature settings, roles, and pending invites. Users whose only role was in this community are deleted too. It cannot be undone.',
                    action: `/communities/${id}/delete`,
                    submitLabel: 'Delete community',
                    errors: deleteErrors.filter((error) => error.inputId === confirmId),
                    typed: input[confirmId] ?? '',
                })}
            </td>
        </tr>
    );
}

// `createErrors`, `renameErrors`, and `deleteErrors` are the field errors of the create, rename, and delete forms.
// Only one form is submitted at a time, so only one of the three lists has errors.
// `input` maps an input id to the text the user typed in the form that failed.
async function renderCommunities(c, { notice = null, createErrors = [], renameErrors = [], deleteErrors = [], input = {}, status = 200 } = {}) {
    const communities = await listCommunities(c.env.DB);
    const list = communities.length > 0
        ? table(['Community', 'Actions'], communities.map((community) => communityRow(community, renameErrors, deleteErrors, input)))
        : <p class="muted">No communities yet.</p>;
    // The create form and the delete dialogs show their own errors. The summary of a rename error goes at the top of the page.
    return page(c, 'Communities', (
        <>
            <h1>Communities</h1>
            {notice}
            {errorSummary(renameErrors)}
            {list}
            <h2>Create a community</h2>
            <Form class="stacked" method="post" action="/communities/create">
                {errorSummary(createErrors)}
                <label>
                    {CREATE_NAME.label}
                    <input
                        name="name"
                        value={input[CREATE_NAME.inputId] ?? ''}
                        required
                        maxlength={MAX_NAME_LENGTH}
                        {...fieldAttributes(createErrors, CREATE_NAME.inputId)}
                    />
                </label>
                {fieldErrorMessage(createErrors, CREATE_NAME.inputId)}
                <button type="submit">Create</button>
            </Form>
        </>
    ), status);
}

// POST /communities/create
export async function createCommunityAction(c) {
    const form = await readForm(c);
    const name = form.get('name') ?? '';
    const result = await createCommunity(c.env.DB, name);
    if (result.error) {
        return renderCommunities(c, {
            createErrors: [fieldError(CREATE_NAME.inputId, CREATE_NAME.label, result.error)],
            input: { [CREATE_NAME.inputId]: name },
            status: 400,
        });
    }
    flashNow(c, 'success', `Community "${result.name}" created.`);
    return renderCommunities(c, { notice: secretNotice(c, `Community "${result.name}" created`, result.secret) });
}

// POST /communities/<id>/rename
export async function renameCommunityAction(c) {
    const form = await readForm(c);
    const id = c.req.param('id');
    const name = form.get('name') ?? '';
    // A field error is shown in the community's row, so the community must exist.
    const community = await loadCommunity(c);
    const result = await renameCommunity(c.env.DB, id, name);
    if (result.error) {
        const inputId = renameInputId(id);
        return renderCommunities(c, {
            renameErrors: [fieldError(inputId, renameLabel(community), result.error)],
            input: { [inputId]: name },
            status: 400,
        });
    }
    if (result.notFound) {
        // The community was deleted after loadCommunity ran.
        throw new NotFoundError();
    }
    setFlash(c, 'success', `Community renamed to "${result.name}".`);
    return c.redirect('/communities', 303);
}

// POST /communities/<id>/delete
export async function deleteCommunityAction(c) {
    const community = await loadCommunity(c);
    const form = await readForm(c);
    if (cleanName(form.get('confirm')) !== community.name) {
        const inputId = confirmInputId(community.id);
        const message = `To delete "${community.name}", type its name exactly: ${community.name}`;
        return renderCommunities(c, {
            deleteErrors: [fieldError(inputId, confirmLabel(community.name), message)],
            input: { [inputId]: form.get('confirm') ?? '' },
            status: 400,
        });
    }
    await revokeClipTokens(c.env, community.id);
    await deleteCommunity(c.env.DB, community.id);
    setFlash(c, 'success', `Community "${community.name}" deleted.`);
    return c.redirect('/communities', 303);
}
