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
import { flashNow, setFlash } from '../flash.js';
import { NotFoundError } from '../errors.js';
import { readForm } from '../http.js';
import { SLUG_MAX_LENGTH, SLUG_SOURCE } from '../slugs.js';
import {
    MAX_NAME_LENGTH,
    createCommunity,
    deleteCommunity,
    getCommunity,
    listCommunities,
    renameCommunity,
    rotateSecret,
} from '../store/communities.js';

// The portal has checked the manageCommunities permission of these routes (see index.js).

// The fields of the create form, by the name that createCommunity() gives them in an error.
// `label` is shown on the form and in the error summary.
const CREATE_FIELDS = {
    id: { inputId: 'create-id', label: 'ID' },
    name: { inputId: 'create-name', label: 'Name' },
};

// Input ids in a row include the community id, so that they are unique on the page.
const renameInputId = (id) => `rename-${id}`;
const confirmInputId = (id) => `confirm-${id}`;

// The names of the inputs in a row. The rename input has no visible label, so the label is for screen readers.
const renameLabel = (community) => `New name for ${community.name}`;
const confirmLabel = (community) => `Type ${community.id} to confirm`;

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

// `errors` are the field errors of the row forms. `input` maps an input id to the text the user typed.
function communityRow(community, errors, input) {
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
                        {...fieldAttributes(errors, renameId)}
                    />{' '}
                    <button type="submit" class="secondary">Rename{rowContext(name)}</button>
                    {fieldErrorMessage(errors, renameId)}
                </Form>
                <Form method="post" action={`/communities/${id}/rotate`}>
                    <button type="submit" class="secondary">Rotate secret{rowContext(`for ${name}`)}</button>
                </Form>
                <Form method="post" action={`/communities/${id}/delete`}>
                    <label>
                        Type <code>{id}</code> to confirm{' '}
                        <input name="confirm" value={input[confirmId] ?? ''} required autocomplete="off" {...fieldAttributes(errors, confirmId)} />
                    </label>{' '}
                    <button type="submit" class="danger">Delete{rowContext(name)}</button>
                    {fieldErrorMessage(errors, confirmId)}
                </Form>
            </td>
        </tr>
    );
}

// `createErrors` are the field errors of the create form, and `rowErrors` are those of a row form.
// Only one form is submitted at a time, so only one of the two lists has errors.
// `input` maps an input id to the text the user typed in the form that failed.
async function renderCommunities(c, { notice = null, createErrors = [], rowErrors = [], input = {}, status = 200 } = {}) {
    const communities = await listCommunities(c.env.DB);
    const list = communities.length > 0
        ? table(['Community', 'Actions'], communities.map((community) => communityRow(community, rowErrors, input)))
        : <p class="muted">No communities yet.</p>;
    const { id: idField, name: nameField } = CREATE_FIELDS;
    // The create form shows its own errors. The summary of a row form goes at the top of the page.
    return page(c, 'Communities', (
        <>
            <h1>Communities</h1>
            {notice}
            {errorSummary(rowErrors)}
            {list}
            <h2>Create a community</h2>
            <Form class="stacked" method="post" action="/communities/create">
                {errorSummary(createErrors)}
                <label>
                    {idField.label}
                    <input
                        name="id"
                        value={input[idField.inputId] ?? ''}
                        required
                        maxlength={SLUG_MAX_LENGTH}
                        pattern={SLUG_SOURCE}
                        {...fieldAttributes(createErrors, idField.inputId, 'id-hint')}
                    />
                </label>
                {fieldErrorMessage(createErrors, idField.inputId)}
                <p class="muted" id="id-hint">1 to {SLUG_MAX_LENGTH} characters: a-z, 0-9, and "-".</p>
                <label>
                    {nameField.label}
                    <input
                        name="name"
                        value={input[nameField.inputId] ?? ''}
                        required
                        maxlength={MAX_NAME_LENGTH}
                        {...fieldAttributes(createErrors, nameField.inputId)}
                    />
                </label>
                {fieldErrorMessage(createErrors, nameField.inputId)}
                <button type="submit">Create</button>
            </Form>
        </>
    ), status);
}

// Shows a secret once, with the Nightbot base command to paste.
function secretNotice(c, title, secret) {
    const command = `$(urlfetch https://${c.env.BOT_HOST}/${secret}/run?$(query))`;
    return (
        <div class="notice">
            <h2>{title}</h2>
            <p>Copy these now. They cannot be shown again. Only a hash of the secret is stored.</p>
            <p>Secret:</p>
            <pre>{secret}</pre>
            <p>Nightbot base command response. Use it for both <code>!botapi</code> and <code>!botapi-mod</code>, in the Nightbot dashboard only:</p>
            <pre>{command}</pre>
        </div>
    );
}

// POST /communities/create
export async function createCommunityAction(c) {
    const form = await readForm(c);
    const id = form.get('id') ?? '';
    const name = form.get('name') ?? '';
    const result = await createCommunity(c.env.DB, id, name);
    if (result.error) {
        const { inputId, label } = CREATE_FIELDS[result.field];
        return renderCommunities(c, {
            createErrors: [fieldError(inputId, label, result.error)],
            input: { [CREATE_FIELDS.id.inputId]: id, [CREATE_FIELDS.name.inputId]: name },
            status: 400,
        });
    }
    flashNow(c, 'success', `Community "${id}" created.`);
    return renderCommunities(c, { notice: secretNotice(c, `Community "${id}" created`, result.secret) });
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
            rowErrors: [fieldError(inputId, renameLabel(community), result.error)],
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

// POST /communities/<id>/rotate
export async function rotateSecretAction(c) {
    const result = await rotateSecret(c.env.DB, c.req.param('id'));
    if (!result) {
        throw new NotFoundError();
    }
    flashNow(c, 'success', `Secret for "${c.req.param('id')}" rotated.`);
    return renderCommunities(c, { notice: secretNotice(c, `New secret for "${c.req.param('id')}"`, result.secret) });
}

// POST /communities/<id>/delete
export async function deleteCommunityAction(c) {
    const community = await loadCommunity(c);
    const form = await readForm(c);
    if (form.get('confirm') !== community.id) {
        const inputId = confirmInputId(community.id);
        const message = `To delete "${community.name}", type its ID exactly: ${community.id}`;
        return renderCommunities(c, {
            rowErrors: [fieldError(inputId, confirmLabel(community), message)],
            input: { [inputId]: form.get('confirm') ?? '' },
            status: 400,
        });
    }
    await deleteCommunity(c.env.DB, community.id);
    setFlash(c, 'success', `Community "${community.id}" deleted.`);
    return c.redirect('/communities', 303);
}
