import { expect, test } from 'vitest';
import { parseNightbotHeader } from '../src/nightbot.js';

test('parseNightbotHeader parses URL-encoded form data', () => {
    const user = parseNightbotHeader('name=night&displayName=N%C4%81ight%20Bot&provider=twitch&userLevel=owner');
    expect(user).toEqual({
        name: 'night',
        displayName: 'Nāight Bot',
        provider: 'twitch',
        userLevel: 'owner',
    });
});

test('parseNightbotHeader returns null for missing or empty values', () => {
    expect(parseNightbotHeader(null)).toBe(null);
    expect(parseNightbotHeader(undefined)).toBe(null);
    expect(parseNightbotHeader('')).toBe(null);
});
