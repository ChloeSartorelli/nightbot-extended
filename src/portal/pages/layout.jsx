import { html } from 'hono/html';
import { personNames } from './names.jsx';
import { clearFlash, flashNow, makeFlash, takeFlash } from '../flash.js';
import {
    CHANNELS_WARNING_AT,
    CLIP_ACCOUNTS_PER_RUN,
    CLIP_ACCOUNTS_WARNING_AT,
    MAX_CHANNELS_PER_RUN,
    capacityLevel,
} from '../../limits.js';
import { logFailure } from '../../log.js';

// The htmx settings. They keep htmx from adding inline styles or using eval, which the CSP blocks.
// Error responses (4xx and 5xx) are swapped in, so that the error pages and forms with errors show.
// No pages are kept in the history cache, because a page can show a secret once.
// Back and Forward then load the page again from the server.
// htmx does not scroll after a boosted swap. src/client/focus.js moves focus, and focus scrolls.
// See src/client/portal.js.
const HTMX_CONFIG = JSON.stringify({
    historyCacheSize: 0,
    scrollIntoViewOnBoost: false,
    refreshOnHistoryMiss: true,
    includeIndicatorStyles: false,
    allowEval: false,
    allowScriptTags: false,
    selfRequestsOnly: true,
    responseHandling: [
        { code: '204', swap: false },
        { code: '[23]..', swap: true },
        { code: '[45]..', swap: true, error: true },
    ],
});

// Id of the error summary. src/client/focus.js moves focus to it after a page swap.
const ERROR_SUMMARY_ID = 'form-error';

// Id of the region that holds the flash message. It is on every page, so a response can swap a new
// message into it (see flashOutOfBand()). Screen readers hear a change in it.
export const FLASH_REGION_ID = 'flash-region';

// `c` is the Hono context. The `user` and `access` variables are set when someone is signed in.
// The title of an error response starts with "Error: ", so screen reader users hear it first.
export function layout(c, title, body, status = 200) {
    const fullTitle = status >= 400 ? `Error: ${title}` : title;
    const tree = (
        <html lang="en">
            <head>
                <meta charset="utf-8" />
                <meta name="viewport" content="width=device-width, initial-scale=1" />
                <title>{fullTitle} - Nightbot Extended</title>
                <link rel="stylesheet" href="/style.css" />
                <meta name="htmx-config" content={HTMX_CONFIG} />
                <script type="module" src="/js/portal.js"></script>
            </head>
            <body hx-boost="true">
                <header class="site-header">
                    <a class="brand" href="/">Nightbot Extended</a>
                    {c.get('user') ? userBar(c) : null}
                </header>
                <main>
                    <div id={FLASH_REGION_ID} aria-live="polite">{flashMessage(takeFlash(c))}</div>
                    {ownerIdsBanner(c)}
                    {clipAccountsBanner(c)}
                    {twitchChannelsBanner(c)}
                    {body}
                </main>
            </body>
        </html>
    );
    // Pages use c.html(), not the jsxRenderer middleware, so add the doctype here.
    // `html` does not escape the JSX output a second time.
    return html`<!DOCTYPE html>${tree}`;
}

// The message at the top of the page. A success is a status, and an error is an alert.
// It can take focus, so that a boosted page swap moves focus to it (see src/client/focus.js).
function flashMessage(flash) {
    if (flash === null) {
        return null;
    }
    const role = flash.type === 'error' ? 'alert' : 'status';
    return <div class={`flash ${flash.type}`} role={role} tabindex="-1">{flash.text}</div>;
}

// Markup for a response to an htmx request that replaces the content of the flash region. Add it
// after the main content of the response. `type` is 'success' or 'error'. Like setFlash(), it throws for
// an unknown type or empty text, and cuts a long text.
// The <div> is inside a <template> because the HTML parser moves a bare <div> out of a table row.
export function flashOutOfBand(type, text) {
    const flash = makeFlash(type, text);
    return (
        <template>
            <div hx-swap-oob={`innerHTML:#${FLASH_REGION_ID}`}>{flashMessage(flash)}</div>
        </template>
    );
}

// A link of the navigation bar. The link to the current page is marked for screen readers.
function navLink(c, href, text) {
    const path = c.req.path;
    const isCurrent = path === href || path.startsWith(`${href}/`);
    return <a href={href} aria-current={isCurrent ? 'page' : undefined}>{text}</a>;
}

function userBar(c) {
    const isOwner = c.get('access')?.isOwner;
    return (
        <nav>
            {isOwner ? (
                <>
                    {navLink(c, '/communities', 'Communities')}{' '}
                    {navLink(c, '/owners', 'System owners')}{' '}
                    {navLink(c, '/users', 'Users')}
                </>
            ) : null}
            {navLink(c, '/account', 'Account')}
            <span class="user">{personNames(c.get('user').logins)}</span>
            <Form method="post" action="/logout"><button type="submit">Sign out</button></Form>
        </nav>
    );
}

// A form. htmx disables the button of the form while the request runs, so a double click does not
// send it twice. `find button` matches only the first button, so a form must have one submit button.
export function Form({ children, ...props }) {
    return <form hx-disabled-elt="find button" {...props}>{children}</form>;
}

// Owners see this while OWNER_IDS is set. It is only needed to create the first owner.
function ownerIdsBanner(c) {
    const isSet = String(c.env.OWNER_IDS ?? '').trim() !== '';
    if (!isSet || !c.get('access')?.isOwner) {
        return null;
    }
    return <p class="banner">OWNER_IDS is no longer needed. Delete the OWNER_IDS secret.</p>;
}

// Shows owners a banner when `count` nears or passes `limit`, the most that one hourly run covers.
// `count` is set only for owners (see loadSession in index.js). `warningAt` is the count where the banner starts.
// `text(level, count)` returns the banner text. `level` is 'near' or 'reached' (see capacityLevel()).
function capacityBanner(count, { warningAt, limit, text }) {
    const level = typeof count === 'number' ? capacityLevel(count, { warningAt, limit }) : null;
    if (level === null) {
        return null;
    }
    return <p class="banner">{text(level, count)}</p>;
}

function clipAccountsBanner(c) {
    return capacityBanner(c.get('clipAccountCount'), {
        warningAt: CLIP_ACCOUNTS_WARNING_AT,
        limit: CLIP_ACCOUNTS_PER_RUN,
        text: (level, count) => {
            const start = `${count} communities have a Twitch account connected for clips. `
                + `Each hourly check covers up to ${CLIP_ACCOUNTS_PER_RUN} accounts. `;
            const ending = level === 'reached'
                ? 'The check skips some tokens.'
                : `Once more than ${CLIP_ACCOUNTS_PER_RUN} communities connect an account, the check will skip some tokens.`;
            return `${start}${ending} Twitch requires each token to be checked every hour.`;
        },
    });
}

function twitchChannelsBanner(c) {
    return capacityBanner(c.get('twitchChannelCount'), {
        warningAt: CHANNELS_WARNING_AT,
        limit: MAX_CHANNELS_PER_RUN,
        text: (level, count) => {
            const start = `${count} communities have a Twitch channel. `
                + `Each hourly name refresh checks up to ${MAX_CHANNELS_PER_RUN} channels. `;
            return level === 'reached'
                ? `${start}The refresh skips some channel names.`
                : `${start}Once more than ${MAX_CHANNELS_PER_RUN} communities set a channel, `
                    + 'the refresh will skip some channel names.';
        },
    });
}

export function page(c, title, body, status = 200) {
    return c.html(layout(c, title, body, status), status);
}

export function notFoundPage(c, message = 'That page does not exist.') {
    return page(c, 'Not found', (
        <>
            <h1>Not found</h1>
            <p>{message} <a href="/">Go home</a>.</p>
        </>
    ), 404);
}

// The page for an unexpected error. If the layout cannot render, it falls back to plain text.
// The message replaces any success message set by the failed request.
// The page also deletes the flash cookie set by the failed request.
export async function serverErrorPage(c) {
    try {
        clearFlash(c);
        flashNow(c, 'error', 'Something went wrong. If you were saving a change, check whether it was saved, then try again.');
        return await page(c, 'Something went wrong', (
            <>
                <h1>Something went wrong</h1>
                <p><a href="/">Go home</a></p>
            </>
        ), 500);
    } catch (layoutError) {
        logFailure('Error page failed', layoutError);
        return c.text('Something went wrong.', 500);
    }
}

export function forbiddenPage(c) {
    return page(c, 'No access', (
        <>
            <h1>No access</h1>
            <p>You are not allowed to do that. <a href="/">Go home</a>.</p>
        </>
    ), 403);
}

// Field errors. A form that is not accepted shows the page again with the input kept, an
// error summary at the top, and the message next to each field that has an error.
// `errors` is a list of fieldError() results. Pass it to errorSummary(), fieldErrorMessage(), and fieldAttributes().

// An error of one field. `inputId` is the id of the input, and `label` is the name that the user sees.
export function fieldError(inputId, label, message) {
    return { inputId, label, message };
}

// The summary of the errors, with a link to each input. Put it at the top of the form.
export function errorSummary(errors) {
    if (errors.length === 0) {
        return null;
    }
    const items = errors.map((error) => (
        <li><a href={`#${error.inputId}`}>{error.label}: {error.message}</a></li>
    ));
    return (
        <div class="error-summary" id={ERROR_SUMMARY_ID} role="alert" tabindex="-1">
            <p>Fix these errors and try again:</p>
            <ul>{items}</ul>
        </div>
    );
}

// Uses "_" because an input id can end in "-error": community ids are slugs, so they never have "_".
function errorMessageId(inputId) {
    return `${inputId}_error`;
}

// The message next to an input. It is null when the input has no error.
export function fieldErrorMessage(errors, inputId) {
    const error = errors.find((entry) => entry.inputId === inputId);
    return error ? <p class="error" id={errorMessageId(inputId)}>{error.message}</p> : null;
}

// The attributes of an input: its id, and a link to its error message and hint.
// `hintId` is the id of a hint under the input, if there is one.
export function fieldAttributes(errors, inputId, hintId = null) {
    const hasError = errors.some((entry) => entry.inputId === inputId);
    const describedBy = [hasError ? errorMessageId(inputId) : null, hintId].filter((id) => id !== null);
    const attributes = { id: inputId };
    if (hasError) {
        attributes['aria-invalid'] = 'true';
    }
    if (describedBy.length > 0) {
        attributes['aria-describedby'] = describedBy.join(' ');
    }
    return attributes;
}

export function roleLabel(role) {
    if (role === 'owner') {
        return 'System owner';
    }
    return role.charAt(0).toUpperCase() + role.slice(1);
}

// The header cell of a column of buttons and links.
export const ACTIONS_HEADER = <span class="visually-hidden">Actions</span>;

// Text for screen readers after the visible word of a button or link, so that each one in a
// table is different. For example: Delete<span class="visually-hidden"> quote 3</span>
export function rowContext(text) {
    return <span class="visually-hidden"> {text}</span>;
}

// A table in a box that scrolls sideways on a narrow screen.
// `columns` is a list of header cells (text or JSX). `rows` is a list of <tr> elements.
// `labelId` is the id of a heading that names the table, for screen readers.
export function table(columns, rows, labelId = undefined) {
    const cells = columns.map((column) => <th>{column}</th>);
    return (
        <div class="table-wrap">
            <table aria-labelledby={labelId}>
                <thead><tr>{cells}</tr></thead>
                <tbody>{rows}</tbody>
            </table>
        </div>
    );
}

// A breadcrumb trail. `items` is a list of { text, href }. The last item is the current page, so it
// has no link. The separators are in the CSS.
export function breadcrumbs(items) {
    const lastIndex = items.length - 1;
    const entries = items.map((item, index) => {
        if (index === lastIndex) {
            return <li aria-current="page">{item.text}</li>;
        }
        return <li>{item.href ? <a href={item.href}>{item.text}</a> : item.text}</li>;
    });
    return (
        <nav aria-label="Breadcrumb" class="breadcrumbs">
            <ol>{entries}</ol>
        </nav>
    );
}
