// Returns { twitchChannels }, the number of communities that have a Twitch channel. The banner for system owners uses it.
export async function countCapacityUse(db) {
    const row = await db
        .prepare('SELECT COUNT(*) AS twitch_channels FROM communities WHERE twitch_channel_id IS NOT NULL')
        .first();
    return { twitchChannels: row.twitch_channels };
}
