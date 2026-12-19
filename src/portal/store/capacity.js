import { CHECKABLE_CLIP_ACCOUNT } from '../../features/clip/store.js';

// Returns { clipAccounts, twitchChannels } for the banners for system owners: the number of connected clip
// accounts that the hourly run checks, and the number of communities that have a Twitch channel.
export async function countCapacityUse(db) {
    const row = await db
        .prepare(
            `SELECT (SELECT COUNT(*) FROM clip_settings WHERE ${CHECKABLE_CLIP_ACCOUNT}) AS clip_accounts, ` +
            '(SELECT COUNT(*) FROM communities WHERE twitch_channel_id IS NOT NULL) AS twitch_channels'
        )
        .first();
    return { clipAccounts: row.clip_accounts, twitchChannels: row.twitch_channels };
}
