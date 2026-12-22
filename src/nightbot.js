// Provider ids and their display names, such as twitch and Twitch.
// The ids are the provider values of the Nightbot-Channel and Nightbot-User headers.
// We assume they match Nightbot's $(provider) values: https://docs.nightbot.tv/variables/provider
export const PROVIDER_NAMES = Object.freeze({
    twitch: 'Twitch',
    discord: 'Discord',
    youtube: 'YouTube',
    soop: 'SOOP',
});

// Parse a Nightbot-User or Nightbot-Channel header.
// The value is URL-encoded form data, for example:
// name=night&displayName=Night&provider=twitch&userLevel=owner
// Returns null when the header is missing or empty.
export function parseNightbotHeader(value) {
    if (!value) {
        return null;
    }
    return Object.fromEntries(new URLSearchParams(value));
}

// Nightbot rejects bodies of 400 characters or more. 380 leaves a margin.
export const MAX_REPLY_LENGTH = 380;
