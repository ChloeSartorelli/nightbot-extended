import { expect, test } from 'vitest';
import { groupByUser, personNames, plainNames } from '../../../src/portal/pages/names.jsx';

const twitch = { provider: 'twitch', providerUserId: '111', displayName: 'Night' };
const discord = { provider: 'discord', providerUserId: '222', displayName: 'Night D' };

// The opening tag of the first chip button, and the ID that it points at.
function chipButton(html) {
    return /<button [^>]*class="chip"[^>]*>/.exec(html)?.[0];
}

function describedBy(html) {
    return /aria-describedby="([^"]+)"/.exec(chipButton(html) ?? '')?.[1];
}

test('a login shows as a button with a provider mark and the name', () => {
    const html = String(personNames([twitch]));
    expect(chipButton(html)).toContain('type="button"');
    expect(/<span class="chip-mark"[^>]*>([^<]*)<\/span>/.exec(html)[1]).toBe('T');
    expect(/<span class="chip-name">([^<]*)<\/span>/.exec(html)[1]).toBe('Night');
});

test('the button points at a tooltip popover with the provider and ID', () => {
    const html = String(personNames([twitch]));
    const id = describedBy(html);
    expect(id).toMatch(/^chip-tip-[0-9a-f]{8}$/);
    const tooltip = new RegExp(`<span [^>]*id="${id}"[^>]*>([^<]*)</span>`).exec(html);
    expect(tooltip[0]).toContain('role="tooltip"');
    expect(tooltip[0]).toContain('popover="manual"');
    expect(tooltip[1]).toBe('Twitch · twitch:111');
});

test('a chip has no tabindex, no title, and no hidden provider text that repeats the tooltip', () => {
    const html = String(personNames([twitch]));
    expect(html).not.toContain('tabindex');
    expect(html).not.toContain('title=');
    expect(html).not.toContain('visually-hidden');
});

test('the same person shown twice gets different tooltip IDs', () => {
    const first = describedBy(String(personNames([twitch])));
    const second = describedBy(String(personNames([twitch])));
    expect(first).not.toBe(second);
});

test('chips next to each other have different tooltip IDs', () => {
    const ids = [...String(personNames([twitch, discord])).matchAll(/ id="(chip-tip-[0-9a-f]+)"/g)].map((match) => match[1]);
    expect(ids.length).toBe(2);
    expect(new Set(ids).size).toBe(2);
});

test('plainNames lists each distinct name once, as text', () => {
    expect(plainNames([twitch, discord])).toBe('Night and Night D');
    expect(plainNames([twitch, { ...discord, displayName: 'Night' }])).toBe('Night');
});

test('a Discord login has the D mark', () => {
    const html = String(personNames([discord]));
    expect(html).toContain('aria-hidden="true">D</span>');
    expect(html).toContain('>Discord · discord:222</span>');
});

test('logins with different names show as separate chips', () => {
    const html = String(personNames([twitch, discord]));
    expect(html.split('class="chip"').length - 1).toBe(2);
});

test('logins with the same name show as one chip whose tooltip lists both logins', () => {
    const html = String(personNames([twitch, { ...discord, displayName: 'Night' }]));
    expect(html.split('class="chip"').length - 1).toBe(1);
    expect(html).toContain('>Twitch · twitch:111\nDiscord · discord:222</span>');
    expect(html).toContain('aria-hidden="true">TD</span>');
});

test('names and IDs are escaped', () => {
    const html = String(personNames([{ provider: 'twitch', providerUserId: '1"><b>', displayName: '<script>alert(1)</script>' }]));
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<b>');
    expect(html).toContain('&lt;script&gt;');
});

test('no logins show nothing', () => {
    expect(String(personNames([]))).toBe('');
});

test('groupByUser groups rows by user, keeps extra fields, and sorts by the first name', () => {
    const rows = [
        { user_id: 1, role: 'admin', provider: 'discord', provider_user_id: '5', display_name: 'zed' },
        { user_id: 1, role: 'admin', provider: 'twitch', provider_user_id: '6', display_name: 'Zed T' },
        { user_id: 2, role: 'editor', provider: 'twitch', provider_user_id: '7', display_name: 'Amy' },
    ];
    const people = groupByUser(rows, (row) => ({ role: row.role }));
    expect(people.map((person) => [person.userId, person.role, person.logins.length])).toEqual([[2, 'editor', 1], [1, 'admin', 2]]);
    expect(people[1].logins[0]).toEqual({ provider: 'discord', providerUserId: '5', displayName: 'zed' });
});
