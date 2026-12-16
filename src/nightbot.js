// Parse a Nightbot-User header.
// The value is URL-encoded form data, for example:
// name=night&displayName=Night&provider=twitch&userLevel=owner
// Returns null when the header is missing or empty.
export function parseNightbotHeader(value) {
    if (!value) {
        return null;
    }
    return Object.fromEntries(new URLSearchParams(value));
}
