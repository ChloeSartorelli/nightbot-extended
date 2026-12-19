// The hourly clip run. It runs from the Worker's second cron trigger (see src/index.js).
//
// It deletes clip records that are `CLIP_RETENTION_HOURS` hours old or more (see store.js).
// Twitch requires apps to check stored tokens every hour
// (see https://dev.twitch.tv/docs/authentication/validate-tokens/).
// This run checks the token of each connected account, up to CLIP_ACCOUNTS_PER_RUN accounts.
// A token that has expired, or that Twitch no longer accepts, is refreshed.
// If Twitch says the refresh token is not valid, the account is marked as needing to be connected again.
//
// The run logs a warning when the number of accounts reaches CLIP_ACCOUNTS_WARNING_AT.
// The request budget of a run is in src/limits.js, next to CLIP_ACCOUNTS_PER_RUN.
//
// If a check fails, the account is not marked as needing to be connected again.
// The run still records the time of the check. This moves the account to the back of the queue,
// so an account that keeps failing cannot block the others.
import { CLIP_ACCOUNTS_PER_RUN, CLIP_ACCOUNTS_WARNING_AT } from '../../limits.js';
import { logCapacityWarning, logFailure } from '../../log.js';
import {
    decryptTokens,
    deleteOldClips,
    encryptTokens,
    getClipProvider,
    listClipAccountsToCheck,
    saveClipChecks,
} from './store.js';
import { refreshUserToken, validateToken } from './twitch.js';

// Checks one account. Returns a result for saveClipChecks().
// Throws if the check fails. This includes tokens that cannot be decrypted, which is a setup fault.
async function checkAccount(env, provider, account, now) {
    const { communityId, ciphertext } = account;
    const result = { communityId, oldCiphertext: ciphertext };
    const tokens = await decryptTokens(env, communityId, ciphertext);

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
    return { ...result, outcome: 'refreshed', ciphertext: await encryptTokens(env, communityId, refreshed) };
}

// Tests pass `now` to fix the date.
export async function runClipMaintenance(env, { now = Date.now() } = {}) {
    const summary = { task: 'clip-maintenance', deleted: 0, checked: 0, refreshed: 0, broken: 0, failed: 0 };

    // A failed delete must not stop the token checks.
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

    // Reads one more than the limit, so that the warning can tell that an account is left out.
    const listed = await listClipAccountsToCheck(env.DB, CLIP_ACCOUNTS_PER_RUN + 1);
    const accounts = listed.slice(0, CLIP_ACCOUNTS_PER_RUN);
    logCapacityWarning('clip-maintenance', 'clip-account', listed.length, {
        warningAt: CLIP_ACCOUNTS_WARNING_AT,
        limit: CLIP_ACCOUNTS_PER_RUN,
    });
    const results = [];
    for (const account of accounts) {
        try {
            results.push(await checkAccount(env, provider, account, now));
        } catch (error) {
            logFailure('Clip token check failed', error);
            results.push({ communityId: account.communityId, oldCiphertext: account.ciphertext, outcome: 'failed' });
        }
    }
    await saveClipChecks(env.DB, results, now);

    for (const result of results) {
        if (result.outcome === 'failed') {
            summary.failed++;
            continue;
        }
        summary.checked++;
        if (result.outcome === 'broken') {
            summary.broken++;
        } else if (result.outcome === 'refreshed') {
            summary.refreshed++;
        }
    }
    console.log(JSON.stringify(summary));
}
