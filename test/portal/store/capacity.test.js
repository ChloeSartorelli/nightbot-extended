import { expect, test } from 'vitest';
import { createCommunity } from '../../helpers/communities.js';
import { makePortalEnv } from '../../helpers/portal.js';
import { countCapacityUse } from '../../../src/portal/store/capacity.js';

test('countCapacityUse counts zero when nothing is set up', async () => {
    expect(await countCapacityUse(makePortalEnv().DB)).toEqual({ twitchChannels: 0 });
});

test('countCapacityUse counts the communities that have a Twitch channel', async () => {
    const env = makePortalEnv();
    for (const id of ['a', 'b', 'c']) {
        await createCommunity(env.DB, id);
    }
    await env.DB.prepare("UPDATE communities SET twitch_channel_id = '1', twitch_channel_name = 'A' WHERE id = 'a'").run();
    await env.DB.prepare("UPDATE communities SET twitch_channel_id = '3', twitch_channel_name = 'C' WHERE id = 'c'").run();
    expect((await countCapacityUse(env.DB)).twitchChannels).toBe(2);
});
