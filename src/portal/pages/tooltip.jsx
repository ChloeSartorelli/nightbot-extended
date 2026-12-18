// A button with a tooltip. src/client/tooltip.js shows and hides the tooltip. It expects this markup: a
// <span class="chip-wrap"> with a button that has aria-describedby, then a popover element with role="tooltip".
import { randomHex } from '../../crypto.js';

// `buttonClass` is the class of the button, `children` is its content, and `text` is the text of the tooltip.
// `attributes` are more attributes of the button.
// The ID has a random part, because a page can show the same tooltip twice. A module-level counter
// is not used, because it would leak how many requests the Worker handled.
export function tooltipButton({ buttonClass, children, text, ...attributes }) {
    const tipId = `chip-tip-${randomHex(4)}`;
    return (
        <span class="chip-wrap">
            <button type="button" class={buttonClass} aria-describedby={tipId} {...attributes}>{children}</button>
            <span role="tooltip" id={tipId} class="chip-tip" popover="manual">{text}</span>
        </span>
    );
}
