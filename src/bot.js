// The chat API, for Nightbot's $(urlfetch). The URL holds the community secret.
// Never add Hono's logger() or any other middleware that logs the URL, the path, or the query.
import { Hono } from 'hono';
import { methodNotAllowed } from 'hono/method-not-allowed';
import { logFailure } from './log.js';
import { parseNightbotHeader } from './nightbot.js';
import { SECRET_LENGTH, sha256Hex } from './crypto.js';
import { InvalidUsageError } from './features/errors.js';
import { FEATURE_OFF_MESSAGE, isFeatureEnabled } from './features/settings.js';

// Nightbot rejects bodies of 400 characters or more. 380 leaves a margin.
const MAX_REPLY_LENGTH = 380;
const ZERO_WIDTH_SPACE = '\u200b';
const ELLIPSIS = '\u2026';
const MOD_LEVELS = ['owner', 'moderator'];

// The path is exactly /<secret>/run, with a secret of the exact length and format we generate.
const RUN_PATH = `/:secret{[0-9a-f]{${SECRET_LENGTH}}}/run`;

// Creates the bot app. `actions` is the chat action registry. It can be replaced in tests.
export function createBot(actions) {
    const app = new Hono();

    // Every reply is plain text, so tell browsers not to guess another type.
    app.use(async (c, next) => {
        c.header('X-Content-Type-Options', 'nosniff');
        await next();
    });
    // Only GET is allowed. HEAD works like GET.
    app.use(methodNotAllowed({
        app,
        onMethodNotAllowed: (c, methods) => c.text('Method not allowed', 405, { Allow: methods.join(', ') }),
    }));
    app.notFound((c) => c.text('Not found', 404));
    app.onError((error, c) => {
        logFailure('Request failed', error);
        return replyText(c, 'Something went wrong.');
    });

    app.get(RUN_PATH, async (c) => {
        // Look up the community by the hash of its secret.
        // A hash lookup leaks nothing useful by timing, so no constant-time compare is needed.
        const community = await c.env.DB
            .prepare('SELECT id, name FROM communities WHERE secret_hash = ?')
            .bind(await sha256Hex(c.req.param('secret')))
            .first();
        if (!community) {
            return c.notFound();
        }

        const params = new URL(c.req.url).searchParams;
        const user = parseNightbotHeader(c.req.header('Nightbot-User') ?? null);
        // The channel is where the command ran. Only its provider is read, never its name or ID.
        const platform = parseNightbotHeader(c.req.header('Nightbot-Channel') ?? null)?.provider;
        const actionName = params.get('action') ?? '';

        // Log who Nightbot says is calling, and from where. Never log the URL: it contains the secret.
        console.log(JSON.stringify({
            action: actionName.slice(0, 64),
            community: community.id,
            name: user?.name ?? null,
            platform: platform ?? null,
            provider: user?.provider ?? null,
            userLevel: user?.userLevel ?? null,
        }));

        if (!Object.hasOwn(actions, actionName)) {
            return replyText(c, 'Unknown command.');
        }
        const action = actions[actionName];
        if (action.platforms && !isAllowedPlatform(action.platforms, platform, user)) {
            // Send an empty body. Nightbot should post nothing (see the live-test checklist).
            return c.text('');
        }
        if (!await isFeatureEnabled(c.env.DB, community.id, action.featureId)) {
            return replyText(c, FEATURE_OFF_MESSAGE);
        }
        if (action.modOnly && !MOD_LEVELS.includes(user?.userLevel)) {
            return replyText(c, 'Only moderators can use that command.');
        }

        let text;
        try {
            text = await action.run({ db: c.env.DB, env: c.env, community, params, user });
        } catch (error) {
            if (!(error instanceof InvalidUsageError)) {
                throw error;
            }
            text = `Usage: ${action.usage}`;
        }
        if (typeof text !== 'string') {
            throw new Error(`Action "${actionName}" must return a string.`);
        }
        return replyText(c, text);
    });

    return app;
}

// Checks the platform of the channel, and the platform of the user when there is one.
// A timer has no Nightbot-User header, so the channel alone decides then.
// An unknown or missing platform is never in the list, so the command is refused.
function isAllowedPlatform(platforms, channelProvider, user) {
    if (!platforms.includes(channelProvider)) {
        return false;
    }
    return user === null || platforms.includes(user.provider);
}

// Stop replies from pinging on Discord. This covers @everyone, @here, and user, role and channel mentions.
// A zero-width space breaks each mention but looks the same in chat.
function neutraliseMentions(text) {
    return text
        .replace(/@(everyone|here)/gi, '@' + ZERO_WIDTH_SPACE + '$1')
        .replace(/<([@#])/g, '<' + ZERO_WIDTH_SPACE + '$1');
}

// Cap the reply length. Count code points, so that a surrogate pair stays whole.
function replyText(c, text) {
    text = neutraliseMentions(text);
    const chars = Array.from(text);
    if (chars.length > MAX_REPLY_LENGTH) {
        text = chars.slice(0, MAX_REPLY_LENGTH - 1).join('') + ELLIPSIS;
    }
    return c.text(text);
}
