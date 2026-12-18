import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { personNames } from '../../src/portal/pages/names.jsx';
import '../../src/client/tooltip.js';
// The real stylesheet, because the tooltip position depends on its popover reset.
import '../../public/style.css';

const twitch = { provider: 'twitch', providerUserId: '111', displayName: 'Night' };
const discord = { provider: 'discord', providerUserId: '222', displayName: 'Day' };

// The real mouse stays where an earlier test left it. Moves it off the chips, and waits for
// any tooltip that it opened to close.
async function moveMouseAway() {
    await userEvent.hover(page.getByText('After'));
    await new Promise((resolve) => setTimeout(resolve, 300));
}

// Puts the chips that the server renders for these logins into the page.
function render(...people) {
    document.body.innerHTML = `<p>Before</p>${people.map((logins) => `<p>${personNames(logins)}</p>`).join('')}<p>After</p>`;
}

const chip = (name) => page.getByRole('button', { name });
const tip = (text) => page.getByText(text);

beforeEach(() => {
    document.body.innerHTML = '';
});

afterEach(async () => {
    await userEvent.keyboard('{Escape}');
});

describe('name chip tooltips', () => {
    test('hovering over a chip shows its tooltip', async () => {
        render([twitch]);
        await userEvent.hover(chip('Night'));
        await expect.element(tip('Twitch · twitch:111')).toBeVisible();
    });

    test('the tooltip is hidden before any interaction', async () => {
        render([twitch]);
        await expect.element(tip('Twitch · twitch:111')).not.toBeVisible();
    });

    test('moving the pointer away hides the tooltip', async () => {
        render([twitch]);
        await userEvent.hover(chip('Night'));
        await expect.element(tip('Twitch · twitch:111')).toBeVisible();
        await userEvent.unhover(chip('Night'));
        await expect.element(tip('Twitch · twitch:111')).not.toBeVisible();
    });

    test('moving the pointer from the chip into the tooltip keeps it open', async () => {
        render([twitch]);
        await userEvent.hover(chip('Night'));
        await userEvent.hover(tip('Twitch · twitch:111'));
        await new Promise((resolve) => setTimeout(resolve, 400));
        await expect.element(tip('Twitch · twitch:111')).toBeVisible();
    });

    test('moving the pointer out of the tooltip hides it', async () => {
        render([twitch]);
        await userEvent.hover(chip('Night'));
        await userEvent.hover(tip('Twitch · twitch:111'));
        await userEvent.unhover(tip('Twitch · twitch:111'));
        await expect.element(tip('Twitch · twitch:111')).not.toBeVisible();
    });

    test('keyboard focus shows the tooltip, and moving focus away hides it', async () => {
        render([twitch], [discord]);
        await userEvent.tab();
        await expect.element(tip('Twitch · twitch:111')).toBeVisible();
        await userEvent.tab();
        await expect.element(tip('Twitch · twitch:111')).not.toBeVisible();
        await expect.element(tip('Discord · discord:222')).toBeVisible();
    });

    test('Escape hides the tooltip and leaves focus on the chip', async () => {
        render([twitch]);
        await userEvent.tab();
        await expect.element(tip('Twitch · twitch:111')).toBeVisible();
        await userEvent.keyboard('{Escape}');
        await expect.element(tip('Twitch · twitch:111')).not.toBeVisible();
        await expect.element(chip('Night')).toHaveFocus();
    });

    test('a mouse click on a hovered chip keeps the tooltip open', async () => {
        render([twitch]);
        await userEvent.hover(chip('Night'));
        await expect.element(tip('Twitch · twitch:111')).toBeVisible();
        await userEvent.click(chip('Night'));
        await new Promise((resolve) => setTimeout(resolve, 300));
        await expect.element(tip('Twitch · twitch:111')).toBeVisible();
    });

    test('Enter on a focused chip keeps the tooltip open', async () => {
        render([twitch]);
        await userEvent.tab();
        await expect.element(tip('Twitch · twitch:111')).toBeVisible();
        await userEvent.keyboard('{Enter}');
        await new Promise((resolve) => setTimeout(resolve, 300));
        await expect.element(tip('Twitch · twitch:111')).toBeVisible();
    });

    test('clicking the tooltip after tabbing to the chip keeps it open', async () => {
        render([twitch]);
        await userEvent.tab();
        await userEvent.hover(tip('Twitch · twitch:111'));
        await userEvent.click(tip('Twitch · twitch:111'));
        await new Promise((resolve) => setTimeout(resolve, 400));
        await expect.element(tip('Twitch · twitch:111')).toBeVisible();
    });

    test('the tooltip is hidden synchronously when it opens, until it is positioned', async () => {
        render([twitch]);
        const tipElement = tip('Twitch · twitch:111').element();
        chip('Night').element().dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
        expect(tipElement.matches(':popover-open')).toBe(true);
        expect(getComputedStyle(tipElement).visibility).toBe('hidden');
        await expect.element(tip('Twitch · twitch:111')).toBeVisible();
    });

    test('an htmx page swap hides the open tooltip', async () => {
        render([twitch]);
        await userEvent.hover(chip('Night'));
        await expect.element(tip('Twitch · twitch:111')).toBeVisible();
        document.body.dispatchEvent(new CustomEvent('htmx:beforeSwap', { bubbles: true }));
        await expect.element(tip('Twitch · twitch:111')).not.toBeVisible();
    });

    test('a long one-word name in a narrow box without a table does not overflow the box', () => {
        const long = { provider: 'twitch', providerUserId: '5', displayName: 'N'.repeat(80) };
        document.body.innerHTML = `<div id="box" style="width: 150px">${personNames([long])}</div>`;
        const box = document.getElementById('box');
        expect(box.scrollWidth).toBeLessThanOrEqual(box.clientWidth);
    });

    test('opening a second tooltip closes the first', async () => {
        render([twitch], [discord]);
        await userEvent.hover(chip('Night'));
        await expect.element(tip('Twitch · twitch:111')).toBeVisible();
        await userEvent.hover(chip('Day'));
        await expect.element(tip('Discord · discord:222')).toBeVisible();
        await expect.element(tip('Twitch · twitch:111')).not.toBeVisible();
    });

    test('a chip in a scroll box shows its tooltip in the top layer, next to the chip', async () => {
        document.body.innerHTML = `<div style="overflow: auto; width: 120px; height: 10px; margin: 40px"><p>${personNames([twitch])}</p></div>`;
        await userEvent.hover(chip('Night'));
        await expect.element(tip('Twitch · twitch:111')).toBeVisible();
        const tipElement = tip('Twitch · twitch:111').element();
        expect(tipElement.matches(':popover-open')).toBe(true);
        const chipBox = chip('Night').element().getBoundingClientRect();
        // Floating UI places it after it measures, so wait for that.
        await expect.poll(() => Math.round(tipElement.getBoundingClientRect().top - chipBox.bottom)).toBe(4);
        expect(Math.abs(tipElement.getBoundingClientRect().left - chipBox.left)).toBeLessThan(2);
        // The tooltip ends below the scroll box, so the box does not clip it.
        const scrollBox = document.querySelector('div');
        expect(tipElement.getBoundingClientRect().bottom).toBeGreaterThan(scrollBox.getBoundingClientRect().bottom);
    });

    test('a chip with a one-word name stays on one line in a narrow table cell', async () => {
        const long = { provider: 'twitch', providerUserId: '5', displayName: 'Nightwalkerfromtheeast' };
        document.body.innerHTML = `<table style="width: 80px"><tr><td class="wrap">${personNames([long])}</td></tr></table>`;
        const box = chip('Nightwalkerfromtheeast').element().getBoundingClientRect();
        const lineHeight = parseFloat(getComputedStyle(chip('Nightwalkerfromtheeast').element()).lineHeight);
        expect(box.height).toBeLessThan(lineHeight * 1.8);
    });

    test('pressing inside the open tooltip keeps it open', async () => {
        render([twitch]);
        await userEvent.hover(chip('Night'));
        await expect.element(tip('Twitch · twitch:111')).toBeVisible();
        tip('Twitch · twitch:111').element().dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse' }));
        await new Promise((resolve) => setTimeout(resolve, 300));
        await expect.element(tip('Twitch · twitch:111')).toBeVisible();
    });

    test('a pen hovers like a mouse', async () => {
        render([twitch]);
        await moveMouseAway();
        chip('Night').element().dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'pen' }));
        await expect.element(tip('Twitch · twitch:111')).toBeVisible();
    });

    describe('on a touch screen', () => {
        const touch = (element, type) => element.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: 'touch' }));

        test('a tap opens the tooltip, and a tap elsewhere closes it', async () => {
            render([twitch]);
            await moveMouseAway();
            const button = chip('Night').element();
            // A touch screen sends a pointerover before the tap. That alone does not open it.
            touch(button, 'pointerover');
            await new Promise((resolve) => setTimeout(resolve, 100));
            await expect.element(tip('Twitch · twitch:111')).not.toBeVisible();

            touch(button, 'pointerdown');
            button.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
            await expect.element(tip('Twitch · twitch:111')).toBeVisible();

            touch(document.body.querySelector('p'), 'pointerdown');
            await expect.element(tip('Twitch · twitch:111')).not.toBeVisible();
        });

        const tap = (button) => {
            touch(button, 'pointerdown');
            button.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
        };

        test('a second tap on the same chip closes the tooltip', async () => {
            render([twitch]);
            await moveMouseAway();
            const button = chip('Night').element();
            tap(button);
            await expect.element(tip('Twitch · twitch:111')).toBeVisible();
            tap(button);
            await expect.element(tip('Twitch · twitch:111')).not.toBeVisible();
        });

        test('a touch that never became a click does not make Enter close the tooltip', async () => {
            render([twitch]);
            await moveMouseAway();
            const button = chip('Night').element();
            button.focus();
            await expect.element(tip('Twitch · twitch:111')).toBeVisible();
            // A touch on the open chip that turned into a drag or a long press: no click follows.
            touch(button, 'pointerdown');
            await userEvent.keyboard('{Enter}');
            await new Promise((resolve) => setTimeout(resolve, 300));
            await expect.element(tip('Twitch · twitch:111')).toBeVisible();
        });

        test('a cancelled touch does not close the tooltip on the next click', async () => {
            render([twitch]);
            await moveMouseAway();
            const button = chip('Night').element();
            tap(button);
            await expect.element(tip('Twitch · twitch:111')).toBeVisible();
            touch(button, 'pointerdown');
            touch(button, 'pointercancel');
            button.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
            await new Promise((resolve) => setTimeout(resolve, 300));
            await expect.element(tip('Twitch · twitch:111')).toBeVisible();
        });
    });
});

describe('greyed button tooltips', () => {
    const greyed = '<button type="button" class="button secondary small tip-button" aria-disabled="true" aria-describedby="grey-tip">Edit</button>'
        + '<span role="tooltip" id="grey-tip" class="chip-tip" popover="manual">Only Clipper can edit this clip.</span>';

    test('focus and hover show the tooltip, and Escape hides it', async () => {
        document.body.innerHTML = `<p>Before</p>${greyed}<p>After</p>`;
        await userEvent.tab();
        await expect.element(tip('Only Clipper can edit this clip.')).toBeVisible();
        await userEvent.keyboard('{Escape}');
        await expect.element(tip('Only Clipper can edit this clip.')).not.toBeVisible();
        await userEvent.hover(page.getByRole('button', { name: 'Edit' }));
        await expect.element(tip('Only Clipper can edit this clip.')).toBeVisible();
    });
});
