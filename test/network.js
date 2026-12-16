// The shared MSW network. Outbound fetch() calls in tests go through it.
// A request without a handler fails the test, so tests never reach the real Twitch or Discord.
import { setupNetwork } from '@msw/cloudflare';

export const network = setupNetwork();

export const unhandledRequests = [];

network.configure({
    onUnhandledFrame({ frame }) {
        const url = frame.data?.request?.url ?? 'unknown URL';
        unhandledRequests.push(url);
        throw new Error(`Unhandled outbound request in a test: ${url}`);
    },
});
