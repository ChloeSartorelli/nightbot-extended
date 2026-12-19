// All clip SQL and rules. Chat, the portal, and the hourly run use this file.
// Every function that holds community data takes the community ID and scopes its queries by it.
// The Twitch tokens are stored encrypted (see encryptText() in src/crypto.js). They are never logged.
import { decryptText, encryptText } from '../../crypto.js';
import { logFailure } from '../../log.js';
import { getProvider } from '../../portal/auth/providers.js';
import { DAY_MS, toDatabaseTime } from '../../portal/store/users.js';
import { isUsableToken, refreshUserToken, revokeTokens } from './twitch.js';

export const MIN_DURATION = 5;
export const MAX_DURATION = 60;
export const DEFAULT_DURATION = 30;

// A token that expires within this time is refreshed before use. It is long enough for a clip request to finish.
const REFRESH_MARGIN_MS = 5 * 60 * 1000;
// SQL: clears the 'token' mark of a row and keeps any other problem. Used when the tokens work.
const CLEAR_TOKEN_PROBLEM = "CASE WHEN token_problem = 'token' THEN NULL ELSE token_problem END";
// SQL: the accounts that the hourly run checks. It skips an account that must be connected again.
export const CHECKABLE_CLIP_ACCOUNT = "token_ciphertext IS NOT NULL AND (token_problem IS NULL OR token_problem != 'token')";
// Clips older than this are not listed, and the hourly run deletes them.
const CLIP_RETENTION_MS = DAY_MS;
export const CLIP_RETENTION_HOURS = CLIP_RETENTION_MS / (60 * 60 * 1000);
const DURATION_ERROR = `The clip length must be a whole number from ${MIN_DURATION} to ${MAX_DURATION} seconds.`;

// Returns the Twitch provider if clips can be set up, or null if Twitch or TOKEN_ENCRYPTION_KEY is missing.
export function getClipProvider(env) {
    return env.TOKEN_ENCRYPTION_KEY ? getProvider(env, 'twitch') : null;
}

function tokenContext(communityId) {
    return `clip:${communityId}`;
}

// Returns { duration, viewerTitles, account: { twitchUserId, displayName } | null, problem: null | 'token' | 'forbidden' }.
// `viewerTitles` is true if the name that a viewer types in !clip is the title of the clip.
export async function getClipSettings(db, communityId) {
    const row = await db
        .prepare(
            'SELECT duration, viewer_titles, twitch_user_id, twitch_display_name, token_ciphertext, token_problem ' +
            'FROM clip_settings WHERE community_id = ?'
        )
        .bind(communityId)
        .first();
    if (!row) {
        return { duration: DEFAULT_DURATION, viewerTitles: true, account: null, problem: null };
    }
    const connected = row.token_ciphertext !== null;
    return {
        duration: row.duration,
        viewerTitles: row.viewer_titles === 1,
        account: connected ? { twitchUserId: row.twitch_user_id, displayName: row.twitch_display_name } : null,
        problem: connected ? row.token_problem : null,
    };
}

// Saves the clip length and whether a viewer can set the title of a clip, in one write.
// Returns { duration } or { error }. The duration must be a string of digits. An error writes nothing.
export async function saveClipSettings(db, communityId, { duration: value, viewerTitles }) {
    const text = String(value ?? '').trim();
    const duration = /^[0-9]{1,3}$/.test(text) ? Number(text) : NaN;
    if (!(duration >= MIN_DURATION && duration <= MAX_DURATION)) {
        return { error: DURATION_ERROR };
    }
    await db
        .prepare(
            'INSERT INTO clip_settings (community_id, duration, viewer_titles) VALUES (?, ?, ?) ' +
            'ON CONFLICT (community_id) DO UPDATE SET duration = excluded.duration, ' +
            'viewer_titles = excluded.viewer_titles'
        )
        .bind(communityId, duration, viewerTitles ? 1 : 0)
        .run();
    return { duration };
}

// Encrypts the tokens for storage. The key context ties the text to the community.
export async function encryptTokens(env, communityId, { accessToken, refreshToken, expiresAt }) {
    return encryptText(
        env.TOKEN_ENCRYPTION_KEY,
        JSON.stringify({ accessToken, refreshToken, expiresAt }),
        tokenContext(communityId)
    );
}

export async function decryptTokens(env, communityId, ciphertext) {
    const tokens = JSON.parse(await decryptText(env.TOKEN_ENCRYPTION_KEY, ciphertext, tokenContext(communityId)));
    const hasTokens = isUsableToken(tokens?.accessToken) && isUsableToken(tokens?.refreshToken);
    if (!hasTokens || typeof tokens.expiresAt !== 'number') {
        throw new Error('The stored tokens are not usable.');
    }
    return tokens;
}

// Saves the connected account and its encrypted tokens. Clears any problem. Returns false, and changes
// nothing, if an account is connected already. Throws if TOKEN_ENCRYPTION_KEY is missing or not valid.
export async function saveClipAccount(env, communityId, { twitchUserId, displayName, accessToken, refreshToken, expiresAt }) {
    const ciphertext = await encryptTokens(env, communityId, { accessToken, refreshToken, expiresAt });
    const result = await env.DB
        .prepare(
            'INSERT INTO clip_settings ' +
            '(community_id, twitch_user_id, twitch_display_name, token_ciphertext, token_problem, checked_at) ' +
            "VALUES (?, ?, ?, ?, NULL, datetime('now')) " +
            'ON CONFLICT (community_id) DO UPDATE SET ' +
            'twitch_user_id = excluded.twitch_user_id, twitch_display_name = excluded.twitch_display_name, ' +
            'token_ciphertext = excluded.token_ciphertext, token_problem = NULL, ' +
            'checked_at = excluded.checked_at ' +
            'WHERE clip_settings.token_ciphertext IS NULL'
        )
        .bind(communityId, twitchUserId, displayName, ciphertext)
        .run();
    return result.meta.changes === 1;
}

// Revokes the Twitch tokens of the community's account, best effort. Does nothing if there is no account,
// or if the tokens cannot be read. Never throws. Used when an account is removed and when a community is deleted.
export async function revokeClipTokens(env, communityId) {
    const provider = getClipProvider(env);
    try {
        const row = await env.DB
            .prepare('SELECT token_ciphertext FROM clip_settings WHERE community_id = ?')
            .bind(communityId)
            .first();
        if (provider && row?.token_ciphertext) {
            await revokeTokens(provider, await decryptTokens(env, communityId, row.token_ciphertext));
        }
    } catch (error) {
        logFailure('Clip token revoke failed', error);
    }
}

// Revokes the tokens at Twitch (best effort), then forgets the account and deletes the saved clips.
// Keeps the clip length and the viewer-title setting.
export async function removeClipAccount(env, communityId) {
    await revokeClipTokens(env, communityId);
    await env.DB.batch([
        env.DB.prepare('DELETE FROM clips WHERE community_id = ?').bind(communityId),
        env.DB
            .prepare(
                'UPDATE clip_settings SET twitch_user_id = NULL, twitch_display_name = NULL, token_ciphertext = NULL, ' +
                'token_problem = NULL, checked_at = NULL WHERE community_id = ?'
            )
            .bind(communityId),
    ]);
}

// Returns the statements to run in the same batch as a change of the community's Twitch channel. `channelId` is the
// new channel, or null when the channel is removed. The saved clips belong to the old channel, so they are deleted.
// A 'forbidden' mark is cleared too, because it describes the old channel. The account stays connected.
// Each statement first checks that the community's channel is now `channelId`, so it changes nothing if the
// change did not happen. This is the `extraStatements` contract of setTwitchChannel() in
// src/portal/store/communities.js.
export function channelChangeStatements(db, communityId, channelId) {
    const channelIsNow = '(SELECT twitch_channel_id FROM communities WHERE id = ?) IS ?';
    const values = [communityId, communityId, channelId];
    return [
        db.prepare(`DELETE FROM clips WHERE community_id = ? AND ${channelIsNow}`)
            .bind(...values),
        db.prepare(`UPDATE clip_settings SET token_problem = NULL WHERE community_id = ? AND token_problem = 'forbidden' AND ${channelIsNow}`)
            .bind(...values),
    ];
}

// Sets the problem to 'token', 'forbidden', or null (no problem). `ciphertext` is the stored tokens that the
// caller used. Saves the problem only if the account still has those tokens.
// A newly connected account never gets an old problem.
export async function setClipProblem(db, communityId, problem, ciphertext) {
    await db
        .prepare('UPDATE clip_settings SET token_problem = ? WHERE community_id = ? AND token_ciphertext = ?')
        .bind(problem, communityId, ciphertext)
        .run();
}

// Returns { accessToken, ciphertext } (`ciphertext` is the stored tokens), or { unavailable } with one of
// these reasons:
//   'noAccount'  no account is connected.
//   'reconnect'  the account must be connected again.
//   'setup'      Twitch or TOKEN_ENCRYPTION_KEY is missing, or the stored tokens cannot be decrypted.
//                This is a setup fault, so the account is not marked.
// Refreshes the token when it expires within 5 minutes, or when `forceRefresh` is true, and saves the new tokens.
// Network errors throw.
export async function getClipAccessToken(env, communityId, { forceRefresh = false } = {}) {
    const row = await env.DB
        .prepare('SELECT token_ciphertext, token_problem FROM clip_settings WHERE community_id = ?')
        .bind(communityId)
        .first();
    if (!row || row.token_ciphertext === null) {
        return { unavailable: 'noAccount' };
    }
    const provider = getClipProvider(env);
    if (!provider) {
        return { unavailable: 'setup' };
    }
    if (row.token_problem === 'token') {
        return { unavailable: 'reconnect' };
    }

    let tokens;
    try {
        tokens = await decryptTokens(env, communityId, row.token_ciphertext);
    } catch (error) {
        logFailure('Clip token decrypt failed', error);
        return { unavailable: 'setup' };
    }
    if (!forceRefresh && tokens.expiresAt - Date.now() > REFRESH_MARGIN_MS) {
        return { accessToken: tokens.accessToken, ciphertext: row.token_ciphertext };
    }

    const refreshed = await refreshUserToken(provider, tokens.refreshToken);
    if (refreshed.invalid) {
        // Another request may have refreshed the tokens first, so the refresh token is old and not invalid.
        const stored = await readChangedTokens(env, communityId, row.token_ciphertext);
        if (stored !== null) {
            return stored;
        }
        await setClipProblem(env.DB, communityId, 'token', row.token_ciphertext);
        return { unavailable: 'reconnect' };
    }
    // Save only if the account did not change in the meantime. The refresh worked, so it also
    // clears a 'token' mark that was set in the meantime.
    const ciphertext = await encryptTokens(env, communityId, refreshed);
    const result = await env.DB
        .prepare(
            "UPDATE clip_settings SET token_ciphertext = ?, checked_at = datetime('now'), " +
            `token_problem = ${CLEAR_TOKEN_PROBLEM} WHERE community_id = ? AND token_ciphertext = ?`
        )
        .bind(ciphertext, communityId, row.token_ciphertext)
        .run();
    if (result.meta.changes === 1) {
        return { accessToken: refreshed.accessToken, ciphertext };
    }
    // The save was skipped. Use the tokens that are stored now, so that the caller's ciphertext matches the row.
    // They differ from the old tokens, or the account is gone, so this is never null.
    const stored = await readChangedTokens(env, communityId, row.token_ciphertext);
    if (stored === null) {
        throw new Error('The clip tokens did not change after a skipped save.');
    }
    return stored;
}

// Reads the account again, after a refresh that could not be used. `oldCiphertext` is the stored tokens before
// the refresh. Does not refresh again. Returns one of:
//   { unavailable: 'noAccount' }   the account is gone.
//   { accessToken, ciphertext }    the stored tokens changed. These are the new ones.
//   { unavailable: 'setup' }       the new tokens cannot be decrypted.
//   null                           the stored tokens did not change.
async function readChangedTokens(env, communityId, oldCiphertext) {
    const row = await env.DB
        .prepare('SELECT token_ciphertext FROM clip_settings WHERE community_id = ?')
        .bind(communityId)
        .first();
    if (!row || row.token_ciphertext === null) {
        return { unavailable: 'noAccount' };
    }
    if (row.token_ciphertext === oldCiphertext) {
        return null;
    }
    try {
        const tokens = await decryptTokens(env, communityId, row.token_ciphertext);
        return { accessToken: tokens.accessToken, ciphertext: row.token_ciphertext };
    } catch (error) {
        logFailure('Clip token decrypt failed', error);
        return { unavailable: 'setup' };
    }
}

// Saves a clip, but only if the account that made it is still connected (`ciphertext` is the stored tokens
// that made it). A clip made while the account is removed is not saved.
export async function recordClip(db, communityId, { clipId, editUrl, title, requestedBy, ciphertext }) {
    await db
        .prepare(
            'INSERT INTO clips (community_id, clip_id, edit_url, title, requested_by) ' +
            'SELECT ?, ?, ?, ?, ? WHERE EXISTS ' +
            '(SELECT 1 FROM clip_settings WHERE community_id = ? AND token_ciphertext = ?) ' +
            'ON CONFLICT (community_id, clip_id) DO NOTHING'
        )
        .bind(communityId, clipId, editUrl, title, requestedBy, communityId, ciphertext)
        .run();
}

// Returns the clips that are younger than CLIP_RETENTION_HOURS, newest first, as
// { clipId, editUrl, title, requestedBy, createdAt }.
export async function listRecentClips(db, communityId, now = Date.now()) {
    const { results } = await db
        .prepare(
            'SELECT clip_id, edit_url, title, requested_by, created_at FROM clips ' +
            'WHERE community_id = ? AND created_at > ? ORDER BY created_at DESC, clip_id'
        )
        .bind(communityId, toDatabaseTime(now - CLIP_RETENTION_MS))
        .all();
    return results.map((row) => ({
        clipId: row.clip_id,
        editUrl: row.edit_url,
        title: row.title,
        requestedBy: row.requested_by,
        createdAt: row.created_at,
    }));
}

// For the hourly run. Deletes the clips that are CLIP_RETENTION_HOURS old or more, in every community.
// Returns the number of rows deleted.
export async function deleteOldClips(db, now = Date.now()) {
    const result = await db
        .prepare('DELETE FROM clips WHERE created_at <= ?')
        .bind(toDatabaseTime(now - CLIP_RETENTION_MS))
        .run();
    return result.meta.changes;
}

// For the hourly run. Returns up to `limit` connected accounts, as { communityId, ciphertext }.
// An account that is marked as needing to be connected again is left out. The oldest check comes first.
// A failed check counts as a check (see saveClipChecks), so every account gets its turn.
export async function listClipAccountsToCheck(db, limit) {
    const { results } = await db
        .prepare(
            `SELECT community_id, token_ciphertext FROM clip_settings WHERE ${CHECKABLE_CLIP_ACCOUNT} ` +
            'ORDER BY checked_at, community_id LIMIT ?'
        )
        .bind(limit)
        .all();
    return results.map((row) => ({ communityId: row.community_id, ciphertext: row.token_ciphertext }));
}

// The SQL that saves one kind of check result (see saveClipChecks). Each ends with the time of the check.
const CHECK_SQL = {
    valid: `UPDATE clip_settings SET checked_at = ?, token_problem = ${CLEAR_TOKEN_PROBLEM}`,
    refreshed: `UPDATE clip_settings SET checked_at = ?, token_ciphertext = ?, token_problem = ${CLEAR_TOKEN_PROBLEM}`,
    broken: "UPDATE clip_settings SET checked_at = ?, token_problem = 'token'",
    failed: 'UPDATE clip_settings SET checked_at = ?',
};

// For the hourly run. Saves every result in one batch, and records the time of the check for each.
// Each result is { communityId, oldCiphertext, outcome }, where `outcome` is one of:
//   'valid'      the tokens work.
//   'refreshed'  the tokens were renewed. The result also has `ciphertext`, the new stored text.
//   'broken'     Twitch refused the refresh token, so the account must be connected again.
//   'failed'     the check did not finish. Nothing else changes, and the next run tries again.
// A result is skipped if the account changed after the run listed it (the ciphertext differs).
export async function saveClipChecks(db, results, now = Date.now()) {
    const checkedAt = toDatabaseTime(now);
    const statements = [];
    for (const result of results) {
        const values = result.outcome === 'refreshed' ? [checkedAt, result.ciphertext] : [checkedAt];
        statements.push(
            db.prepare(`${CHECK_SQL[result.outcome]} WHERE community_id = ? AND token_ciphertext = ?`)
                .bind(...values, result.communityId, result.oldCiphertext)
        );
    }
    if (statements.length > 0) {
        await db.batch(statements);
    }
}
