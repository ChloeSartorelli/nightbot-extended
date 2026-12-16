import { createBot } from './bot.js';
import { handlePortalRequest } from './portal/index.js';
import { actions } from './features/index.js';
import { refreshNames } from './refresh-names.js';

const bot = createBot(actions);

// One Worker serves two hostnames: the portal (ADMIN_HOST) and the bot API (any other host).
export default {
    async fetch(request, env) {
        if (new URL(request.url).hostname === env.ADMIN_HOST) {
            return handlePortalRequest(request, env);
        }
        return bot.fetch(request, env);
    },

    // Cloudflare calls this on the cron trigger in wrangler.jsonc.
    async scheduled(controller, env, ctx) {
        ctx.waitUntil(refreshNames(env));
    },
};
