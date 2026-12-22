// All clip SQL and rules. Chat, the portal, and the hourly run use this file.
// One Twitch account makes the clips for every community (the clip_account table). The community
// settings and the saved clips are scoped by the community ID.
// The Twitch tokens are stored encrypted (see encryptText() in src/crypto.js). They are never logged.
import { decryptText, encryptText, randomToken, sha256Hex } from '../../crypto.js';
import { logFailure } from '../../log.js';
import { getProvider } from '../../portal/auth/providers.js';
import { DAY_MS, toDatabaseTime } from '../../portal/store/users.js';
import { isUsableToken, refreshUserToken, revokeTokens } from './twitch.js';

export const MIN_DURATION = 5;
export const MAX_DURATION = 60;
export const DEFAULT_DURATION = 30;

// A token that expires within this time is refreshed before use. It is long enough for a clip request to finish.
const REFRESH_MARGIN_MS = 5 * 60 * 1000;
// Clips older than this are not listed, and the hourly run deletes them. It must not be more than 24 hours.
// The list links to Twitch's edit link for a clip, and that link works for up to 24 hours (less if the clip
// is published). See `edit_url` in https://dev.twitch.tv/docs/api/reference/clips
const CLIP_RETENTION_MS = DAY_MS;
export const CLIP_RETENTION_HOURS = CLIP_RETENTION_MS / (60 * 60 * 1000);
// How long a connect link works (see createClipConnectLink).
export const CONNECT_LINK_LIFETIME_MINUTES = 5;
// After a link is opened, it lasts this long for the person to finish at Twitch. It is the same as the
// lifetime of the login cookie (OAUTH_COOKIE_MAX_AGE_SECONDS in src/portal/auth/routes.jsx, which uses this value).
export const CONNECT_LINK_OPEN_MINUTES = 10;
const DURATION_ERROR = `The clip length must be a whole number from ${MIN_DURATION} to ${MAX_DURATION} seconds.`;

// Returns the Twitch provider if clips can be set up, or null if Twitch or TOKEN_ENCRYPTION_KEY is missing.
export function getClipProvider(env) {
    return env.TOKEN_ENCRYPTION_KEY ? getProvider(env, 'twitch') : null;
}

// The key context of the tokens. There is one account for the whole site, so the context is fixed.
const TOKEN_CONTEXT = 'clip-account';

// Returns the site's clip account as { twitchUserId, displayName, broken }, or null if none is connected.
// `broken` is true if the account must be connected again.
export async function getClipAccount(db) {
    const row = await db
        .prepare('SELECT twitch_user_id, twitch_display_name, token_broken FROM clip_account')
        .first();
    if (!row) {
        return null;
    }
    return { twitchUserId: row.twitch_user_id, displayName: row.twitch_display_name, broken: row.token_broken === 1 };
}

// Returns { duration, viewerTitles, forbidden } for the community.
// `viewerTitles` is true if the name that a viewer types in !clip is the title of the clip.
// `forbidden` is true if Twitch refused the last clip of the community's channel.
export async function getClipSettings(db, communityId) {
    const row = await db
        .prepare('SELECT duration, viewer_titles, forbidden FROM clip_settings WHERE community_id = ?')
        .bind(communityId)
        .first();
    if (!row) {
        return { duration: DEFAULT_DURATION, viewerTitles: true, forbidden: false };
    }
    return { duration: row.duration, viewerTitles: row.viewer_titles === 1, forbidden: row.forbidden === 1 };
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

// Encrypts the tokens for storage.
export async function encryptTokens(env, { accessToken, refreshToken, expiresAt }) {
    return encryptText(env.TOKEN_ENCRYPTION_KEY, JSON.stringify({ accessToken, refreshToken, expiresAt }), TOKEN_CONTEXT);
}

export async function decryptTokens(env, ciphertext) {
    const tokens = JSON.parse(await decryptText(env.TOKEN_ENCRYPTION_KEY, ciphertext, TOKEN_CONTEXT));
    const hasTokens = isUsableToken(tokens?.accessToken) && isUsableToken(tokens?.refreshToken);
    if (!hasTokens || typeof tokens.expiresAt !== 'number') {
        throw new Error('The stored tokens are not usable.');
    }
    return tokens;
}

// Saves the site's clip account and its encrypted tokens. Returns false, and changes nothing, if an account
// is connected already. Throws if TOKEN_ENCRYPTION_KEY is missing or not valid.
// No community has a 'forbidden' mark while no account is connected (see removeClipAccount and setClipForbidden).
// The same batch deletes every connect link, so no link works while an account is connected.
export async function saveClipAccount(env, { twitchUserId, displayName, accessToken, refreshToken, expiresAt }) {
    const ciphertext = await encryptTokens(env, { accessToken, refreshToken, expiresAt });
    const [inserted] = await env.DB.batch([
        env.DB
            .prepare(
                'INSERT INTO clip_account (id, twitch_user_id, twitch_display_name, token_ciphertext) ' +
                'VALUES (1, ?, ?, ?) ON CONFLICT (id) DO NOTHING'
            )
            .bind(twitchUserId, displayName, ciphertext),
        env.DB.prepare('DELETE FROM clip_connect_links'),
    ]);
    return inserted.meta.changes === 1;
}

// Makes a one-time link that lets a person with no portal session connect the site's account. Replaces any older link,
// so at most one link exists. Returns the raw token. Only its hash is stored. The link lasts CONNECT_LINK_LIFETIME_MINUTES.
export async function createClipConnectLink(db, userId) {
    const token = randomToken();
    await db.batch([
        db.prepare('DELETE FROM clip_connect_links'),
        db
            .prepare("INSERT INTO clip_connect_links (token_hash, user_id, expires_at) VALUES (?, ?, datetime('now', ?))")
            .bind(await sha256Hex(token), userId, `+${CONNECT_LINK_LIFETIME_MINUTES} minutes`),
    ]);
    return token;
}

// Opens a connect link. Binds it to the OAuth `state` of the flow that the caller starts, so the link works once.
// Returns the ID of the user who made the link, or null if the link is unknown, expired, or opened already.
// The link then lasts CONNECT_LINK_OPEN_MINUTES more. Only the hash of the state is stored.
export async function bindClipConnectLink(db, token, state) {
    const row = await db
        .prepare(
            "UPDATE clip_connect_links SET state_hash = ?, expires_at = datetime('now', ?) " +
            "WHERE token_hash = ? AND state_hash IS NULL AND expires_at > datetime('now') RETURNING user_id"
        )
        .bind(await sha256Hex(state), `+${CONNECT_LINK_OPEN_MINUTES} minutes`, await sha256Hex(token))
        .first();
    return row ? row.user_id : null;
}

// For the Twitch callback of a connect link. Uses up the link that is bound to this OAuth `state`.
// Returns the ID of the user who made the link, or null if no link is bound to it or the link expired.
// The user comes from here, never from the login cookie, because a person can forge the cookie.
export async function claimClipConnectLink(db, state) {
    const row = await db
        .prepare("DELETE FROM clip_connect_links WHERE state_hash = ? AND expires_at > datetime('now') RETURNING user_id")
        .bind(await sha256Hex(state))
        .first();
    return row ? row.user_id : null;
}

// Revokes the Twitch tokens of the clip account, best effort. Does nothing if there is no account,
// or if the tokens cannot be read. Never throws.
async function revokeClipTokens(env) {
    const provider = getClipProvider(env);
    try {
        const row = await env.DB.prepare('SELECT token_ciphertext FROM clip_account').first();
        if (provider && row?.token_ciphertext) {
            await revokeTokens(provider, await decryptTokens(env, row.token_ciphertext));
        }
    } catch (error) {
        logFailure('Clip token revoke failed', error);
    }
}

// Revokes the tokens at Twitch (best effort), then in one batch forgets the account, deletes the saved clips
// of every community, and clears the 'forbidden' mark of every community. Keeps the clip settings.
export async function removeClipAccount(env) {
    await revokeClipTokens(env);
    await env.DB.batch([
        env.DB.prepare('DELETE FROM clip_account'),
        env.DB.prepare('DELETE FROM clips'),
        env.DB.prepare('UPDATE clip_settings SET forbidden = 0 WHERE forbidden = 1'),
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
        db.prepare(`UPDATE clip_settings SET forbidden = 0 WHERE community_id = ? AND forbidden = 1 AND ${channelIsNow}`)
            .bind(...values),
    ];
}

// Marks the community as refused by Twitch for its channel. `twitchUserId` is the account that tried.
// Saves the mark only if that account is still the connected account.
export async function setClipForbidden(db, communityId, twitchUserId) {
    await db
        .prepare(
            'INSERT INTO clip_settings (community_id, forbidden) ' +
            'SELECT ?, 1 WHERE EXISTS (SELECT 1 FROM clip_account WHERE twitch_user_id = ?) ' +
            'ON CONFLICT (community_id) DO UPDATE SET forbidden = 1'
        )
        .bind(communityId, twitchUserId)
        .run();
}

// Clears the 'forbidden' mark of the community. Used when a clip is made.
export async function clearClipForbidden(db, communityId) {
    await db
        .prepare('UPDATE clip_settings SET forbidden = 0 WHERE community_id = ? AND forbidden = 1')
        .bind(communityId)
        .run();
}

// Marks the account as needing to be connected again. `ciphertext` is the stored tokens that the caller used.
// Saves the mark only if the account still has those tokens. A newly connected account is never marked.
export async function setClipTokenBroken(db, ciphertext) {
    await db
        .prepare('UPDATE clip_account SET token_broken = 1 WHERE token_ciphertext = ?')
        .bind(ciphertext)
        .run();
}

// Returns { accessToken, ciphertext, twitchUserId } (`ciphertext` is the stored tokens), or { unavailable }
// with one of these reasons:
//   'noAccount'  no account is connected.
//   'reconnect'  the account must be connected again.
//   'setup'      Twitch or TOKEN_ENCRYPTION_KEY is missing, or the stored tokens cannot be decrypted.
//                This is a setup fault, so the account is not marked.
// Refreshes the token when it expires within 5 minutes, or when `forceRefresh` is true, and saves the new tokens.
// Network errors throw.
export async function getClipAccessToken(env, { forceRefresh = false } = {}) {
    const row = await env.DB
        .prepare('SELECT twitch_user_id, token_ciphertext, token_broken FROM clip_account')
        .first();
    if (!row) {
        return { unavailable: 'noAccount' };
    }
    const provider = getClipProvider(env);
    if (!provider) {
        return { unavailable: 'setup' };
    }
    if (row.token_broken === 1) {
        return { unavailable: 'reconnect' };
    }

    let tokens;
    try {
        tokens = await decryptTokens(env, row.token_ciphertext);
    } catch (error) {
        logFailure('Clip token decrypt failed', error);
        return { unavailable: 'setup' };
    }
    if (!forceRefresh && tokens.expiresAt - Date.now() > REFRESH_MARGIN_MS) {
        return { accessToken: tokens.accessToken, ciphertext: row.token_ciphertext, twitchUserId: row.twitch_user_id };
    }

    const refreshed = await refreshUserToken(provider, tokens.refreshToken);
    if (refreshed.invalid) {
        // Another request may have refreshed the tokens first, so the refresh token is old and not invalid.
        const stored = await readChangedTokens(env, row.token_ciphertext);
        if (stored !== null) {
            return stored;
        }
        await setClipTokenBroken(env.DB, row.token_ciphertext);
        return { unavailable: 'reconnect' };
    }
    // Save only if the account did not change in the meantime. The refresh worked, so it also
    // clears a 'broken' mark that was set in the meantime.
    const ciphertext = await encryptTokens(env, refreshed);
    const result = await env.DB
        .prepare(
            'UPDATE clip_account SET token_ciphertext = ?, token_broken = 0 ' +
            'WHERE token_ciphertext = ?'
        )
        .bind(ciphertext, row.token_ciphertext)
        .run();
    if (result.meta.changes === 1) {
        return { accessToken: refreshed.accessToken, ciphertext, twitchUserId: row.twitch_user_id };
    }
    // The save was skipped. Use the tokens that are stored now, so that the caller's ciphertext matches the row.
    // They differ from the old tokens, or the account is gone, so this is never null.
    const stored = await readChangedTokens(env, row.token_ciphertext);
    if (stored === null) {
        throw new Error('The clip tokens did not change after a skipped save.');
    }
    return stored;
}

// Reads the account again, after a refresh that could not be used. `oldCiphertext` is the stored tokens before
// the refresh. Does not refresh again. Returns one of:
//   { unavailable: 'noAccount' }   the account is gone.
//   { accessToken, ciphertext, twitchUserId }   the stored tokens changed. These are the new ones.
//   { unavailable: 'setup' }       the new tokens cannot be decrypted.
//   null                           the stored tokens did not change.
async function readChangedTokens(env, oldCiphertext) {
    const row = await env.DB.prepare('SELECT twitch_user_id, token_ciphertext FROM clip_account').first();
    if (!row) {
        return { unavailable: 'noAccount' };
    }
    if (row.token_ciphertext === oldCiphertext) {
        return null;
    }
    try {
        const tokens = await decryptTokens(env, row.token_ciphertext);
        return { accessToken: tokens.accessToken, ciphertext: row.token_ciphertext, twitchUserId: row.twitch_user_id };
    } catch (error) {
        logFailure('Clip token decrypt failed', error);
        return { unavailable: 'setup' };
    }
}

// Saves a clip if the account that made it (`twitchUserId`) is still connected. A clip made while the account
// is removed is not saved. The guard compares the account ID, because another request can refresh the tokens.
export async function recordClip(db, communityId, { clipId, editUrl, title, requestedBy, twitchUserId }) {
    await db
        .prepare(
            'INSERT INTO clips (community_id, clip_id, edit_url, title, requested_by) ' +
            'SELECT ?, ?, ?, ?, ? WHERE EXISTS ' +
            '(SELECT 1 FROM clip_account WHERE twitch_user_id = ?) ' +
            'ON CONFLICT (community_id, clip_id) DO NOTHING'
        )
        .bind(communityId, clipId, editUrl, title, requestedBy, twitchUserId)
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

// For the hourly run. Returns { ciphertext } for the connected account, or null if none is connected
// or the account is marked as needing to be connected again.
export async function getClipAccountToCheck(db) {
    const row = await db
        .prepare('SELECT token_ciphertext FROM clip_account WHERE token_broken = 0')
        .first();
    return row ? { ciphertext: row.token_ciphertext } : null;
}

// The SQL that saves one kind of check result (see saveClipCheck).
const CHECK_SQL = {
    valid: 'UPDATE clip_account SET token_broken = 0',
    refreshed: 'UPDATE clip_account SET token_ciphertext = ?, token_broken = 0',
    broken: 'UPDATE clip_account SET token_broken = 1',
};

// For the hourly run. Saves the result of the check.
// The result is { oldCiphertext, outcome }, where `outcome` is one of:
//   'valid'      the tokens work.
//   'refreshed'  the tokens were renewed. The result also has `ciphertext`, the new stored text.
//   'broken'     Twitch refused the refresh token, so the account must be connected again.
//   'failed'     the check did not finish. Nothing is saved, and the next run tries again.
// The result is skipped if the account changed after the run read it (the ciphertext differs).
export async function saveClipCheck(db, result) {
    if (!Object.hasOwn(CHECK_SQL, result.outcome)) {
        return;
    }
    const values = result.outcome === 'refreshed' ? [result.ciphertext] : [];
    await db
        .prepare(`${CHECK_SQL[result.outcome]} WHERE token_ciphertext = ?`)
        .bind(...values, result.oldCiphertext)
        .run();
}
