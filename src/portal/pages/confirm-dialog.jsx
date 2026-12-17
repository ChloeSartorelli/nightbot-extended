import { Form, errorSummary, fieldAttributes, fieldErrorMessage, rowContext } from './layout.jsx';

// A risky action asks for the community's name in a modal dialog. The opener and Cancel buttons use
// invoker commands, so they work without JavaScript. src/client/confirm-dialog.js keeps the Confirm
// button disabled until the typed text matches. The server checks the text too.
// Each dialog on a page needs its own `dialogId`. The ids inside it end in "_title" and "_text".
// Community ids are slugs and never have "_", so these cannot match the id of another element.

// The label of the input. The page shows it with the name in <code>. Error messages use the plain text.
const PROMPT_START = 'Type ';
const PROMPT_END = ' to confirm';
export const confirmLabel = (name) => `${PROMPT_START}${name}${PROMPT_END}`;

// The button that opens the dialog. `context` is the text for screen readers after the label.
export function confirmOpener({ dialogId, label, context = null, class: className }) {
    return (
        <button type="button" class={className} commandfor={dialogId} command="show-modal">
            {label}{context ? rowContext(context) : null}
        </button>
    );
}

// The dialog. `name` is the text to type. `errors` are the field errors of the form, and `typed` is the
// text that the user typed. When `errors` is not empty, the dialog has the `open` attribute, so that it
// shows without JavaScript. The script turns it into a modal (see data-open).
// Confirm is the first button, because Form disables the first button of a form while it submits.
export function confirmDialog({ dialogId, inputId, name, heading, description, action, submitLabel, errors = [], typed = '' }) {
    const titleId = `${dialogId}_title`;
    const textId = `${dialogId}_text`;
    return (
        <dialog
            id={dialogId}
            data-confirm-dialog
            data-confirm-name={name}
            open={errors.length > 0 ? true : undefined}
            data-open={errors.length > 0 ? 'true' : undefined}
            aria-labelledby={titleId}
            aria-describedby={textId}
        >
            <Form method="post" action={action}>
                {errorSummary(errors)}
                <h2 id={titleId}>{heading}</h2>
                <p id={textId}>{description}</p>
                <label>
                    <span>{PROMPT_START}<code>{name}</code>{PROMPT_END}</span>
                    <input name="confirm" value={typed} required autofocus autocomplete="off" {...fieldAttributes(errors, inputId)} />
                </label>
                {fieldErrorMessage(errors, inputId)}
                <div class="buttons">
                    <button type="submit" class="danger">{submitLabel}</button>
                    <button type="button" class="secondary" commandfor={dialogId} command="close">Cancel</button>
                </div>
            </Form>
        </dialog>
    );
}

// A dialog that asks for a yes or no, with no typed text. Use it for a smaller risk, such as one row of a
// table. `children` is the text under the heading, `fields` is hidden inputs for the form, and `dialogId`
// must be different for each dialog on the page. Use confirmOpener() for the button that opens it.
// It has no data attributes of src/client/confirm-dialog.js, so the script leaves it alone.
// Focus starts on Cancel, so that Enter does not delete by mistake.
export function simpleConfirmDialog({ dialogId, heading, children, action, submitLabel, fields = null }) {
    const titleId = `${dialogId}_title`;
    return (
        <dialog id={dialogId} class="confirm-dialog" aria-labelledby={titleId}>
            <h2 id={titleId}>{heading}</h2>
            {children}
            <Form method="post" action={action}>
                {fields}
                <div class="buttons">
                    <button type="submit" class="danger">{submitLabel}</button>
                    <button type="button" class="secondary" commandfor={dialogId} command="close" autofocus>Cancel</button>
                </div>
            </Form>
        </dialog>
    );
}
