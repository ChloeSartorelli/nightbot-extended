import { expect, test } from 'vitest';
import { get, makePortalEnv, signIn } from '../../helpers/portal.js';
import { createCommunity } from '../../helpers/communities.js';

test('the sign-in page says that the first sign-in needs an invite link', async () => {
    const { body } = await get(makePortalEnv(), '/');
    expect(body).toContain('You need an invite link the first time you sign in.');
});

test('with no providers set up, the sign-in page says so', async () => {
    const env = makePortalEnv({ TWITCH_CLIENT_ID: undefined, DISCORD_CLIENT_ID: undefined });
    const { body } = await get(env, '/');
    expect(body).toContain('No sign-in providers are set up');
});

test('a signed-in user with nothing to open sees an empty list', async () => {
    const env = makePortalEnv();
    const { cookie } = await signIn(env);
    const { response, body } = await get(env, '/', { cookie });
    expect(response.status).toBe(200);
    expect(body).toContain('There are no communities yet.');
});

test('a user with exactly one community is redirected to it', async () => {
    const env = makePortalEnv();
    await createCommunity(env.DB, 'main');
    await createCommunity(env.DB, 'other');
    const { cookie } = await signIn(env, { roles: { main: 'editor' } });
    const { response } = await get(env, '/', { cookie });
    expect(response.status).toBe(303);
    expect(response.headers.get('Location')).toBe('/c/main');
});

test('a user with several communities sees a list of theirs only', async () => {
    const env = makePortalEnv();
    await createCommunity(env.DB, 'a');
    await createCommunity(env.DB, 'b');
    await createCommunity(env.DB, 'c');
    const { cookie } = await signIn(env, { roles: { a: 'editor', b: 'admin' } });
    const { response, body } = await get(env, '/', { cookie });
    expect(response.status).toBe(200);
    expect(body).toContain('>Name of a</a>');
    expect(body).toContain('>Name of b</a>');
    expect(body).not.toContain('Name of c');
});

test('an owner sees every community and is not redirected, even with one', async () => {
    const env = makePortalEnv();
    await createCommunity(env.DB, 'only');
    const { cookie } = await signIn(env, { owner: true });
    const { response, body } = await get(env, '/', { cookie });
    expect(response.status).toBe(200);
    expect(body).toContain('>Name of only</a>');
});
