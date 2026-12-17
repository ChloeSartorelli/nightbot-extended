// Portal pages for quotes: /c/<community>/quotes
import {
    ACTIONS_HEADER,
    Form,
    errorSummary,
    fieldAttributes,
    fieldError,
    fieldErrorMessage,
    page,
    rowContext,
    table,
} from '../../portal/pages/layout.jsx';
import { featureHelpLinks } from '../../portal/pages/feature-help.jsx';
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
//   GET  /<num>/edit        edit form
//   POST /<num>/edit        save the edit
//   GET  /<num>/delete      confirm page
//   POST /<num>/delete      delete
export function portal(app) {
    app.get('/', (c) => showList(c));
    app.post('/add', addAction);
    app.get(`/${NUM}/edit`, (c) => showEdit(c, readListState(queryParams(c))));
    app.post(`/${NUM}/edit`, editAction);
    app.get(`/${NUM}/delete`, showDelete);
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

// `errors` is a list of fieldError() results.
async function showList(c, { errors = [], text = '', status = 200 } = {}) {
    const community = c.get('community');
    const base = baseUrl(c);
    const state = readListState(queryParams(c));
    const { quotes, hasPrevious, hasNext } = await listQuotes(c.env.DB, community.id, state);

    const rows = quotes.map((quote) => (
        <tr>
            <td>{quote.num}</td>
            <td class="wrap">{quote.text}</td>
            <td>{quote.addedBy}</td>
            <td>{quote.createdAt.slice(0, 10)}</td>
            <td class="actions">
                <a href={listUrl(`${base}/${quote.num}/edit`, state)}>Edit{rowContext(`quote ${quote.num}`)}</a>{' '}
                <a href={listUrl(`${base}/${quote.num}/delete`, state)}>Delete{rowContext(`quote ${quote.num}`)}</a>
            </td>
        </tr>
    ));
    const previous = hasPrevious ? <a href={listUrl(base, { ...state, page: state.page - 1 })}>Previous</a> : null;
    const next = hasNext ? <a href={listUrl(base, { ...state, page: state.page + 1 })}>Next</a> : null;

    const list = quotes.length > 0
        ? table(['#', 'Quote', 'Added by', 'Date', ACTIONS_HEADER], rows)
        : <p class="muted">{state.search !== '' ? 'No quotes match your search.' : 'No quotes yet.'}</p>;

    return page(c, `Quotes in ${community.name}`, (
        <>
            <h1>Quotes in {community.name}</h1>
            <p><a href={`/c/${community.id}`}>Back to {community.name}</a></p>
            <p>{featureHelpLinks(community.id, c.get('feature'))}</p>
            <Form class="search" role="search" method="get" action={base}>
                <input name="q" value={state.search} maxlength={MAX_SEARCH_LENGTH} aria-label="Search quotes" />
                <button type="submit">Search</button>
                {state.search !== '' ? <a href={base}>Clear</a> : null}
            </Form>
            {list}
            <p class="pager">{previous} {next}</p>
            <h2>Add a quote</h2>
            <Form class="stacked wide" method="post" action={`${base}/add`}>
                {errorSummary(errors)}
                {textField(errors, text)}
                <button type="submit">Add</button>
            </Form>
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
            <h1>Edit quote #{num}</h1>
            <p><a href={listUrl(base, state)}>Back to the list</a></p>
            <Form class="stacked wide" method="post" action={`${base}/${num}/edit`}>
                {errorSummary(errors)}
                {stateFields(state)}
                {textField(errors, text ?? quote.text)}
                <button type="submit">Save</button>
            </Form>
        </>
    ), status);
}

async function editAction(c) {
    const num = readNumOrThrow(c);
    const form = await readForm(c);
    const text = form.get('text') ?? '';
    const result = await updateQuoteText(c.env.DB, c.get('community').id, num, text);
    if (!result.ok && result.code === 'not_found') {
        throw new NotFoundError();
    }
    const state = readListState(form);
    if (!result.ok) {
        return showEdit(c, state, { errors: [fieldError(TEXT_INPUT_ID, 'Quote', result.error)], text, status: 400 });
    }
    setFlash(c, 'success', `Quote #${num} saved.`);
    return c.redirect(listUrl(baseUrl(c), state), 303);
}

async function showDelete(c) {
    const base = baseUrl(c);
    const { num, quote } = await loadQuote(c);
    const state = readListState(queryParams(c));
    return page(c, `Delete quote #${num}`, (
        <>
            <h1>Delete quote #{num}?</h1>
            <p class="wrap">{quote.text}</p>
            <p>This cannot be undone.</p>
            <Form method="post" action={`${base}/${num}/delete`}>
                {stateFields(state)}
                <div class="buttons"><button type="submit" class="danger">Delete</button> <a href={listUrl(base, state)}>Cancel</a></div>
            </Form>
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
