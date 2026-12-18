// Tooltips for name chips and greyed buttons, following the WAI-ARIA tooltip pattern. The server renders each one
// as a button with aria-describedby, followed by a popover element with role="tooltip"
// (see tooltipButton() in src/portal/pages/tooltip.jsx). This script shows and hides that popover.
// It uses event delegation, so it works on every page.
//
// The tooltip uses popover="manual" and our own handlers. It does not use popovertarget, for
// these reasons:
//   - Native toggling closes the tooltip on a mouse click.
//   - popovertarget gives the button disclosure semantics (aria-expanded), not the tooltip pattern.
// Hover needs a script anyway, because popover="hint" and interestfor are not Baseline.
import { autoUpdate, computePosition, flip, offset, shift } from '@floating-ui/dom';

const CHIP_SELECTOR = 'button.chip[aria-describedby], button.tip-button[aria-describedby]';
const HIDE_DELAY_MS = 100;

// The chip whose tooltip is open: { chip, tip, stopUpdate }. Only one is open at a time.
let open = null;
let hideTimer = null;
// True if a touch started on a chip whose tooltip was open. The tap that follows then closes it.
let closeOnTap = false;

function isOpenFor(chip) {
    return open !== null && open.chip === chip;
}

// True if the pointer is over the open tooltip.
function isPointerOverOpenTip() {
    return open !== null && open.tip.matches(':hover');
}

function chipOf(target) {
    return target instanceof Element ? target.closest(CHIP_SELECTOR) : null;
}

// True if the node is inside the open chip or its tooltip.
function isInsideOpen(node) {
    return open !== null && node instanceof Node && (open.chip.contains(node) || open.tip.contains(node));
}

function cancelHide() {
    clearTimeout(hideTimer);
    hideTimer = null;
}

function hideNow() {
    cancelHide();
    if (open === null) {
        return;
    }
    open.stopUpdate();
    if (open.tip.matches(':popover-open')) {
        open.tip.hidePopover();
    }
    open = null;
}

function hideSoon() {
    cancelHide();
    hideTimer = setTimeout(hideNow, HIDE_DELAY_MS);
}

function show(chip) {
    if (isOpenFor(chip)) {
        cancelHide();
        return;
    }
    hideNow();
    const tip = document.getElementById(chip.getAttribute('aria-describedby'));
    if (tip === null) {
        return;
    }
    // Stay invisible until the first position is set, so it does not flash in the wrong place.
    tip.style.visibility = 'hidden';
    tip.showPopover();
    const position = () => computePosition(chip, tip, {
        strategy: 'fixed',
        placement: 'bottom-start',
        middleware: [offset(4), flip(), shift({ padding: 8 })],
    }).then(({ x, y }) => {
        tip.style.left = `${x}px`;
        tip.style.top = `${y}px`;
        tip.style.visibility = '';
    }).catch((error) => {
        console.error('Tooltip position failed', error);
        if (open !== null && open.tip === tip) {
            hideNow();
        }
    });
    open = { chip, tip, stopUpdate: autoUpdate(chip, tip, position) };
}

// Hover opens the tooltip for a mouse or a pen. A touch tap also sends pointer events, so they
// are ignored here. The click handler handles touch.
document.addEventListener('pointerover', (event) => {
    const chip = chipOf(event.target);
    if (chip !== null && event.pointerType !== 'touch') {
        show(chip);
    } else if (isInsideOpen(event.target)) {
        cancelHide();
    }
});

// The pointer can move from the chip to its tooltip, and back, without hiding it.
document.addEventListener('pointerout', (event) => {
    if (open === null || event.pointerType === 'touch') {
        return;
    }
    if (isInsideOpen(event.target) && !isInsideOpen(event.relatedTarget)) {
        hideSoon();
    }
});

// htmx can replace the page while a tooltip is open.
document.addEventListener('htmx:beforeSwap', () => {
    if (open !== null) {
        hideNow();
    }
});

document.addEventListener('focusin', (event) => {
    const chip = chipOf(event.target);
    if (chip !== null) {
        show(chip);
    }
});

document.addEventListener('focusout', (event) => {
    if (chipOf(event.target) === null) {
        return;
    }
    // Pressing on the tooltip, for example to select the ID, takes focus from the chip.
    if (isPointerOverOpenTip()) {
        return;
    }
    hideNow();
});

// A press outside the chip and its tooltip closes the tooltip. Safari does not focus a button
// on a tap, so no blur event fires to close it.
document.addEventListener('pointerdown', (event) => {
    if (open !== null && !isInsideOpen(event.target)) {
        hideNow();
    }
    const chip = chipOf(event.target);
    closeOnTap = event.pointerType === 'touch' && chip !== null && isOpenFor(chip);
});

document.addEventListener('pointercancel', () => {
    closeOnTap = false;
});

// A click shows the tooltip. A mouse or pen user has already hovered, and a keyboard user has
// already focused the chip, so a click must not close it. Only a touch tap toggles it.
document.addEventListener('click', (event) => {
    const chip = chipOf(event.target);
    if (chip === null) {
        return;
    }
    const closes = event.detail > 0 && closeOnTap;
    closeOnTap = false;
    if (closes) {
        hideNow();
    } else {
        show(chip);
    }
});

// Escape hides the tooltip. Focus stays where it is.
document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
        hideNow();
    }
});
