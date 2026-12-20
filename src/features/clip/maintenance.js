// The hourly clip run. It runs from the Worker's second cron trigger (see src/index.js).
//
// It deletes clip records that are `CLIP_RETENTION_HOURS` hours old or more (see store.js).
// Twitch requires apps to check stored tokens every hour
// (see https://dev.twitch.tv/docs/authentication/validate-tokens/).
// This run checks the token of the site's clip account, if one is connected and not marked as broken.
// A token that has expired, or that Twitch no longer accepts, is refreshed.
// If Twitch says the refresh token is not valid, the account is marked as needing to be connected again.
//
// If the check fails, the account is not marked as needing to be connected again. The next run tries again.
import { logFailure } from '../../log.js';
import {
    decryptTokens,
    deleteOldClips,
    encryptTokens,
    getClipAccountToCheck,
    getClipProvider,
    saveClipCheck,
} from './store.js';
import { refreshUserToken, validateToken } from './twitch.js';

// Checks the account. Returns a result for saveClipCheck().
// Throws if the check fails. This includes tokens that cannot be decrypted, which is a setup fault.
async function checkAccount(env, provider, account, now) {
    const { ciphertext } = account;
    const result = { oldCiphertext: ciphertext };
    const tokens = await decryptTokens(env, ciphertext);

    let needsRefresh = tokens.expiresAt <= now;
    if (!needsRefresh) {
        needsRefresh = !(await validateToken(tokens.accessToken)).valid;
    }
    if (!needsRefresh) {
        return { ...result, outcome: 'valid' };
    }

    const refreshed = await refreshUserToken(provider, tokens.refreshToken);
    if (refreshed.invalid) {
        return { ...result, outcome: 'broken' };
    }
    return { ...result, outcome: 'refreshed', ciphertext: await encryptTokens(env, refreshed) };
}

// Tests pass `now` to fix the date.
export async function runClipMaintenance(env, { now = Date.now() } = {}) {
    const summary = { task: 'clip-maintenance', deleted: 0, checked: 0, refreshed: 0, broken: 0, failed: 0 };

    // A failed delete must not stop the token check.
    try {
        summary.deleted = await deleteOldClips(env.DB, now);
    } catch (error) {
        logFailure('Clip delete failed', error);
        summary.deleteFailed = true;
    }

    const provider = getClipProvider(env);
    if (!provider) {
        console.log(JSON.stringify({ ...summary, skipped: true }));
        return;
    }

    const account = await getClipAccountToCheck(env.DB);
    if (account !== null) {
        let result;
        try {
            result = await checkAccount(env, provider, account, now);
        } catch (error) {
            logFailure('Clip token check failed', error);
            result = { oldCiphertext: account.ciphertext, outcome: 'failed' };
        }
        await saveClipCheck(env.DB, result);

        if (result.outcome === 'failed') {
            summary.failed++;
        } else {
            summary.checked++;
            if (result.outcome === 'broken') {
                summary.broken++;
            } else if (result.outcome === 'refreshed') {
                summary.refreshed++;
            }
        }
    }
    console.log(JSON.stringify(summary));
}
