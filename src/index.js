import { createBot } from './bot.js';
import { handlePortalRequest } from './portal/index.js';
import { actions } from './features/index.js';
import { refreshNames } from './refresh-names.js';
import { runClipMaintenance } from './features/clip/maintenance.js';
import { CLIP_MAINTENANCE_CRON, NAME_REFRESH_CRON } from './cron.js';

// Put constants in other files. The Workers runtime does not start when this file exports a value that is not a handler.
// The test keeps this file to one default export.

const bot = createBot(actions);

// One Worker serves two hostnames: the portal (ADMIN_HOST) and the bot API (any other host).
export default {
    async fetch(request, env) {
        if (new URL(request.url).hostname === env.ADMIN_HOST) {
            return handlePortalRequest(request, env);
        }
        return bot.fetch(request, env);
    },

    async scheduled(controller, env, ctx) {
        if (controller.cron === NAME_REFRESH_CRON) {
            ctx.waitUntil(refreshNames(env));
        } else if (controller.cron === CLIP_MAINTENANCE_CRON) {
            ctx.waitUntil(runClipMaintenance(env));
        } else {
            console.error('Unknown cron trigger', { cron: controller.cron });
        }
    },
};
