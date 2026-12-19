// Portal pages for quotes: /c/<community>/quotes
import {
    ACTIONS_HEADER,
    Form,
    breadcrumbs,
    errorSummary,
    fieldAttributes,
    fieldError,
    fieldErrorMessage,
    flashOutOfBand,
    page,
    rowContext,
    table,
} from '../../portal/pages/layout.jsx';
import { confirmOpener, simpleConfirmDialog } from '../../portal/pages/confirm-dialog.jsx';
import { featureHelpLinks, featureOffBanner } from '../../portal/pages/feature-help.jsx';
import { NotFoundError } from '../../portal/errors.js';
import { setFlash } from '../../portal/flash.js';
import { readForm } from '../../portal/http.js';
import { parsePositiveInt } from '../../params.js';
import { addQuote, deleteQuote, formatRule, getQuote, listQuotes, updateQuoteText } from './store.js';

const MAX_SEARCH_LENGTH = 100;
const MAX_PAGE = 100000;

const NUM = ':num{[0-9]{1,9}}';

// Adds the quotes pages. The portal mounts them at /c/:community/quotes. Routes:
//   GET  /                  list, with search and paging
//   POST /add               add a quote
//   GET  /<num>/edit        edit form (the page for edit without JavaScript)
//   POST /<num>/edit        save the edit. With the field `inline`, it answers with a table row
//   GET  /<num>/row         the row of the list, as HTML for htmx
//   GET  /<num>/edit-row    the row of the list, with the edit form in it, as HTML for htmx
//   POST /<num>/delete      delete
export function portal(app) {
    app.get('/', (c) => showList(c));
    app.post('/add', addAction);
    app.get(`/${NUM}/edit`, (c) => showEdit(c, readListState(queryParams(c))));
    app.post(`/${NUM}/edit`, editAction);
    app.get(`/${NUM}/row`, showRow);
    app.get(`/${NUM}/edit-row`, showEditRow);
    app.post(`/${NUM}/delete`, deleteAction);
}

function queryParams(c) {
    return new URL(c.req.url).searchParams;
}

function baseUrl(c) {
    return `/c/${c.get('community').id}/quotes`;
}

// The quote number in the path. The route pattern allows 1 to 9 digits, but 0 is not a quote.
function readNum(c) {
    return parsePositiveInt(c.req.param('num'));
}

// The quote number in the path. Throws NotFoundError when it is not a quote number.
function readNumOrThrow(c) {
    const num = readNum(c);
    if (num === null) {
        throw new NotFoundError();
    }
    return num;
}

// Returns { num, quote } for the quote in the path. Throws NotFoundError when there is none.
async function loadQuote(c) {
    const num = readNumOrThrow(c);
    const quote = await getQuote(c.env.DB, c.get('community').id, num);
    if (!quote) {
        throw new NotFoundError();
    }
    return { num, quote };
}

// Search text and page number, from the query string or a form.
function readListState(params) {
    const search = (params.get('q') ?? '').trim().slice(0, MAX_SEARCH_LENGTH);
    const value = parsePositiveInt(params.get('page') ?? '');
    return { search, page: value !== null && value <= MAX_PAGE ? value : 1 };
}

// URL of the list, keeping the search and page only when they are not the defaults.
function listUrl(base, { search, page: pageNumber }) {
    const query = new URLSearchParams();
    if (search !== '') {
        query.set('q', search);
    }
    if (pageNumber > 1) {
        query.set('page', String(pageNumber));
    }
    const text = query.toString();
    return text === '' ? base : `${base}?${text}`;
}

// Hidden fields that carry the search and page through a form.
function stateFields({ search, page: pageNumber }) {
    return (
        <>
            <input type="hidden" name="q" value={search} />
            <input type="hidden" name="page" value={pageNumber} />
        </>
    );
}

const TEXT_INPUT_ID = 'quote-text';
const TEXT_HINT_ID = 'quote-text-hint';

// The quote text field with its error message.
function textField(errors, text) {
    return (
        <>
            <label>Quote <input name="text" value={text} required {...fieldAttributes(errors, TEXT_INPUT_ID, TEXT_HINT_ID)} /></label>
            {fieldErrorMessage(errors, TEXT_INPUT_ID)}
            <p id={TEXT_HINT_ID} class="muted">{formatRule()}</p>
        </>
    );
}

// Id of the input of the edit row of a quote.
const rowInputId = (num) => `quote-text-${num}`;

const rowUrl = (base, num, suffix, state) => listUrl(`${base}/${num}/${suffix}`, state);

// The Edit and Delete buttons of a row. The Edit link opens the edit page. htmx swaps in the edit row instead.
function quoteActions(base, quote, state) {
    const num = quote.num;
    const context = `quote ${num}`;
    const dialogId = `delete-quote-${num}`;
    return (
        <td class="actions">
            <a
                href={rowUrl(base, num, 'edit', state)}
                class="button secondary small"
                data-edit-link
                hx-get={rowUrl(base, num, 'edit-row', state)}
                hx-target="closest tr" hx-select="[data-inline-row]"
                hx-swap="outerHTML"
            >Edit{rowContext(context)}</a>{' '}
            {confirmOpener({ dialogId, label: 'Delete', context, class: 'secondary' })}
            {simpleConfirmDialog({
                dialogId,
                heading: `Delete quote #${num}?`,
                action: `${base}/${num}/delete`,
                submitLabel: 'Delete',
                fields: stateFields(state),
                children: (
                    <>
                        <p class="wrap">{quote.text}</p>
                        <p>This cannot be undone.</p>
                    </>
                ),
            })}
        </td>
    );
}

// A row of the list. While Quotes is off (`isOn` is false), the row has no Edit or Delete.
function quoteRow(base, quote, state, isOn) {
    return (
        <tr data-inline-row>
            <td>{quote.num}</td>
            <td class="wrap">{quote.text}</td>
            <td>{quote.addedBy}</td>
            <td>{quote.createdAt.slice(0, 10)}</td>
            {isOn ? quoteActions(base, quote, state) : null}
        </tr>
    );
}

// A row of the list with the edit form in it. The input is in the quote cell and joins the form in the
// actions cell with the `form` attribute, so Enter submits. `errors` is a list of fieldError() results.
function editRow(base, quote, state, { errors = [], text = quote.text } = {}) {
    const num = quote.num;
    const inputId = rowInputId(num);
    const hintId = `quote-text-hint-${num}`;
    const formId = `quote-edit-${num}`;
    const action = `${base}/${num}/edit`;
    return (
        <tr data-inline-row>
            <td>{num}</td>
            <td class="wrap">
                <label>
                    <span class="visually-hidden">Quote #{num}</span>
                    <input name="text" value={text} required form={formId} data-inline-input {...fieldAttributes(errors, inputId, hintId)} />
                </label>
                {fieldErrorMessage(errors, inputId)}
                <p id={hintId} class="muted">{formatRule()}</p>
            </td>
            <td>{quote.addedBy}</td>
            <td>{quote.createdAt.slice(0, 10)}</td>
            <td class="actions">
                <Form id={formId} method="post" action={action} hx-post={action} hx-target="closest tr" hx-select="[data-inline-row]" hx-swap="outerHTML">
                    <input type="hidden" name="inline" value="1" />
                    {stateFields(state)}
                    <button type="submit">Save{rowContext(`quote ${num}`)}</button>
                    {' '}
                    <button type="button" class="secondary" hx-get={rowUrl(base, num, 'row', state)} hx-target="closest tr" hx-select="[data-inline-row]" hx-swap="outerHTML" hx-disabled-elt="this">
                        Cancel{rowContext(`quote ${num}`)}
                    </button>
                </Form>
            </td>
        </tr>
    );
}

// The breadcrumb of the quotes pages. `current` is the text of the current page.
// `listHref` is the link of "Quotes", or undefined when "Quotes" is the current page.
function quotesCrumbs(c, current, listHref) {
    const community = c.get('community');
    const items = [{ text: community.name, href: `/c/${community.id}` }];
    if (listHref === undefined) {
        items.push({ text: 'Quotes' });
    } else {
        items.push({ text: 'Quotes', href: listHref }, { text: current });
    }
    return breadcrumbs(items);
}

// `errors` is a list of fieldError() results.
async function showList(c, { errors = [], text = '', status = 200 } = {}) {
    const community = c.get('community');
    const base = baseUrl(c);
    const state = readListState(queryParams(c));
    const { quotes, hasPrevious, hasNext } = await listQuotes(c.env.DB, community.id, state);

    const isOn = c.get('featureIsOn');
    const rows = quotes.map((quote) => quoteRow(base, quote, state, isOn));
    const previous = hasPrevious ? <a href={listUrl(base, { ...state, page: state.page - 1 })}>Previous</a> : null;
    const next = hasNext ? <a href={listUrl(base, { ...state, page: state.page + 1 })}>Next</a> : null;

    const headings = ['#', 'Quote', 'Added by', 'Date'];
    const list = quotes.length > 0
        ? table(isOn ? [...headings, ACTIONS_HEADER] : headings, rows)
        : <p class="muted">{state.search !== '' ? 'No quotes match your search.' : 'No quotes yet.'}</p>;

    return page(c, `Quotes in ${community.name}`, (
        <>
            {quotesCrumbs(c, 'Quotes')}
            <h1>Quotes in {community.name}</h1>
            {isOn ? null : featureOffBanner(c, c.get('feature'), 'You can still read the quotes.')}
            <p>{featureHelpLinks(community.id, c.get('feature'))}</p>
            <Form class="search" role="search" method="get" action={base}>
                <input name="q" value={state.search} maxlength={MAX_SEARCH_LENGTH} aria-label="Search quotes" />
                <button type="submit">Search</button>
                {state.search !== '' ? <a href={base}>Clear</a> : null}
            </Form>
            {list}
            <p class="pager">{previous} {next}</p>
            {isOn ? (
                <>
                    <h2>Add a quote</h2>
                    <Form class="stacked wide" method="post" action={`${base}/add`}>
                        {errorSummary(errors)}
                        {textField(errors, text)}
                        <button type="submit">Add</button>
                    </Form>
                </>
            ) : null}
        </>
    ), status);
}

async function addAction(c) {
    const text = (await readForm(c)).get('text') ?? '';
    const result = await addQuote(c.env.DB, c.get('community').id, text, c.get('user').displayName);
    if (!result.ok) {
        return showList(c, { errors: [fieldError(TEXT_INPUT_ID, 'Quote', result.error)], text, status: 400 });
    }
    setFlash(c, 'success', `Quote #${result.num} added.`);
    return c.redirect(baseUrl(c), 303);
}

// Reads the quote number from the path. `state` is the search and page to return to.
async function showEdit(c, state, { errors = [], text, status = 200 } = {}) {
    const base = baseUrl(c);
    const { num, quote } = await loadQuote(c);
    return page(c, `Edit quote #${num}`, (
        <>
            {quotesCrumbs(c, `Edit quote #${num}`, listUrl(base, state))}
            <h1>Edit quote #{num}</h1>
            <Form class="stacked wide" method="post" action={`${base}/${num}/edit`}>
                {errorSummary(errors)}
                {stateFields(state)}
                {textField(errors, text ?? quote.text)}
                <button type="submit">Save</button>
            </Form>
        </>
    ), status);
}

// The row of one quote, for htmx. The state is in the query string.
async function showRow(c) {
    const { quote } = await loadQuote(c);
    return c.html(quoteRow(baseUrl(c), quote, readListState(queryParams(c)), true));
}

async function showEditRow(c) {
    const { quote } = await loadQuote(c);
    return c.html(editRow(baseUrl(c), quote, readListState(queryParams(c))));
}

async function editAction(c) {
    const num = readNumOrThrow(c);
    const form = await readForm(c);
    const text = form.get('text') ?? '';
    const isInline = form.get('inline') === '1';
    const result = await updateQuoteText(c.env.DB, c.get('community').id, num, text);
    if (!result.ok && result.code === 'not_found') {
        throw new NotFoundError();
    }
    const state = readListState(form);
    if (isInline) {
        return inlineEditResponse(c, num, state, result, text);
    }
    if (!result.ok) {
        return showEdit(c, state, { errors: [fieldError(TEXT_INPUT_ID, 'Quote', result.error)], text, status: 400 });
    }
    setFlash(c, 'success', `Quote #${num} saved.`);
    return c.redirect(listUrl(baseUrl(c), state), 303);
}

// The answer to a save from an edit row. A success returns the normal row and a message for the
// flash region. An error returns the edit row with the error and the typed text (status 400).
async function inlineEditResponse(c, num, state, result, text) {
    const base = baseUrl(c);
    const { quote } = await loadQuote(c);
    if (!result.ok) {
        const errors = [fieldError(rowInputId(num), 'Quote', result.error)];
        return c.html(editRow(base, quote, state, { errors, text }), 400);
    }
    return c.html((
        <>
            {quoteRow(base, quote, state, true)}
            {flashOutOfBand('success', `Quote #${num} saved.`)}
        </>
    ));
}

async function deleteAction(c) {
    const num = readNumOrThrow(c);
    const form = await readForm(c);
    const deleted = await deleteQuote(c.env.DB, c.get('community').id, num);
    if (deleted) {
        setFlash(c, 'success', `Quote #${num} deleted.`);
    } else {
        setFlash(c, 'error', `Quote #${num} does not exist. It may already be deleted.`);
    }
    return c.redirect(listUrl(baseUrl(c), readListState(form)), 303);
}
