import { expect, test } from 'vitest';
import { env } from 'cloudflare:workers';
import { createCommunity, enableFeature } from '../helpers/communities.js';
import { isFeatureEnabled, listEnabledFeatureIds, saveEnabledFeatures } from '../../src/features/settings.js';

// Turns one feature on or off, leaving the others alone.
const setFeatureEnabled = (db, communityId, featureId, enabled) =>
    saveEnabledFeatures(db, communityId, [featureId], new Set(enabled ? [featureId] : []));

const rows = (communityId) => env.DB
    .prepare('SELECT feature_id, enabled FROM community_features WHERE community_id = ? ORDER BY feature_id')
    .bind(communityId)
    .all()
    .then(({ results }) => results);

test('a feature with no row is off', async () => {
    await createCommunity(env.DB, 'main');
    expect(await isFeatureEnabled(env.DB, 'main', 'quotes')).toBe(false);
    expect((await listEnabledFeatureIds(env.DB, 'main')).size).toBe(0);
});

test('saveEnabledFeatures turns a feature on', async () => {
    await createCommunity(env.DB, 'main');
    await setFeatureEnabled(env.DB, 'main', 'quotes', true);
    expect(await isFeatureEnabled(env.DB, 'main', 'quotes')).toBe(true);
});

test('saveEnabledFeatures turns a feature off and keeps the row', async () => {
    await createCommunity(env.DB, 'main');
    await setFeatureEnabled(env.DB, 'main', 'quotes', true);
    await setFeatureEnabled(env.DB, 'main', 'quotes', false);
    expect(await isFeatureEnabled(env.DB, 'main', 'quotes')).toBe(false);
    expect(await rows('main')).toEqual([{ feature_id: 'quotes', enabled: 0 }]);
});

test('saveEnabledFeatures twice with the same value leaves one row', async () => {
    await createCommunity(env.DB, 'main');
    await setFeatureEnabled(env.DB, 'main', 'quotes', true);
    await setFeatureEnabled(env.DB, 'main', 'quotes', true);
    expect(await rows('main')).toEqual([{ feature_id: 'quotes', enabled: 1 }]);
});

test('listEnabledFeatureIds returns only the enabled ids of that community', async () => {
    await createCommunity(env.DB, 'main');
    await createCommunity(env.DB, 'other');
    await enableFeature(env.DB, 'main', 'quotes');
    await enableFeature(env.DB, 'main', 'hello');
    await setFeatureEnabled(env.DB, 'main', 'hello', false);
    await enableFeature(env.DB, 'other', 'extra');
    expect(await listEnabledFeatureIds(env.DB, 'main')).toEqual(new Set(['quotes']));
});

test('a feature that is on in one community is off in another', async () => {
    await createCommunity(env.DB, 'main');
    await createCommunity(env.DB, 'other');
    await setFeatureEnabled(env.DB, 'main', 'quotes', true);
    expect(await isFeatureEnabled(env.DB, 'other', 'quotes')).toBe(false);
});

test('feature ids are bound values, not SQL', async () => {
    await createCommunity(env.DB, 'main');
    const id = "x' OR '1'='1";
    await setFeatureEnabled(env.DB, 'main', id, true);
    expect(await isFeatureEnabled(env.DB, 'main', "' OR '1'='1")).toBe(false);
    expect(await isFeatureEnabled(env.DB, 'main', id)).toBe(true);
});

test('saveEnabledFeatures sets every listed feature in one call, and leaves unlisted ones alone', async () => {
    await createCommunity(env.DB, 'main');
    await enableFeature(env.DB, 'main', 'other-feature');
    await saveEnabledFeatures(env.DB, 'main', ['alpha', 'beta', 'gamma'], new Set(['alpha', 'gamma']));
    expect(await rows('main')).toEqual([
        { feature_id: 'alpha', enabled: 1 },
        { feature_id: 'beta', enabled: 0 },
        { feature_id: 'gamma', enabled: 1 },
        { feature_id: 'other-feature', enabled: 1 },
    ]);
});

test('saveEnabledFeatures with no features changes nothing', async () => {
    await createCommunity(env.DB, 'main');
    await saveEnabledFeatures(env.DB, 'main', [], new Set());
    expect(await rows('main')).toEqual([]);
});
