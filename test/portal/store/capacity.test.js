import { expect, test } from 'vitest';
import { createCommunity } from '../../helpers/communities.js';
import { makePortalEnv } from '../../helpers/portal.js';
import { countCapacityUse } from '../../../src/portal/store/capacity.js';
import { saveClipAccount, saveClipSettings, setClipProblem } from '../../../src/features/clip/store.js';

const account = () => ({
    twitchUserId: '99',
    displayName: 'Clipper',
    accessToken: 'the-access-token',
    refreshToken: 'the-refresh-token',
    expiresAt: Date.now() + 3600 * 1000,
});

async function ciphertextOf(env, communityId) {
    return env.DB.prepare('SELECT token_ciphertext FROM clip_settings WHERE community_id = ?').bind(communityId).first('token_ciphertext');
}

test('countCapacityUse counts zero when nothing is set up', async () => {
    expect(await countCapacityUse(makePortalEnv().DB)).toEqual({ clipAccounts: 0, twitchChannels: 0 });
});

test('countCapacityUse counts the clip accounts that the hourly run checks', async () => {
    const env = makePortalEnv();
    for (const id of ['a', 'b', 'c', 'd', 'e']) {
        await createCommunity(env.DB, id);
    }
    await saveClipAccount(env, 'a', account());
    await saveClipAccount(env, 'b', account());
    await saveClipAccount(env, 'c', account());
    await saveClipAccount(env, 'd', account());
    // No account, only a length.
    await saveClipSettings(env.DB, 'e', { duration: '10', viewerTitles: true });
    // The run skips an account that must be connected again, and does not skip one that Twitch refused a clip for.
    await setClipProblem(env.DB, 'c', 'token', await ciphertextOf(env, 'c'));
    await setClipProblem(env.DB, 'd', 'forbidden', await ciphertextOf(env, 'd'));
    expect((await countCapacityUse(env.DB)).clipAccounts).toBe(3);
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
