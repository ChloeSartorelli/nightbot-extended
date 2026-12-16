// Per-community feature settings, in the community_features table. Chat and the portal both use this file.
// Today the only setting is whether the feature is on.

// The reply in chat and the text of the portal page when a feature is off.
export const FEATURE_OFF_MESSAGE = 'That feature isn\'t enabled for this community.';

// Returns a Set of the feature IDs that are on for the community.
export async function listEnabledFeatureIds(db, communityId) {
    const { results } = await db
        .prepare('SELECT feature_id FROM community_features WHERE community_id = ? AND enabled = 1')
        .bind(communityId)
        .all();
    return new Set(results.map((row) => row.feature_id));
}

export async function isFeatureEnabled(db, communityId, featureId) {
    const row = await db
        .prepare('SELECT enabled FROM community_features WHERE community_id = ? AND feature_id = ?')
        .bind(communityId, featureId)
        .first();
    return row?.enabled === 1;
}

// Turns each feature in `featureIds` on if it is in `enabledIds`, and off if not.
// One batch, so either all rows change or none do. Rows stay when a feature is turned off.
export async function saveEnabledFeatures(db, communityId, featureIds, enabledIds) {
    const upsert = db.prepare(
        'INSERT INTO community_features (community_id, feature_id, enabled) VALUES (?, ?, ?) ' +
        'ON CONFLICT (community_id, feature_id) DO UPDATE SET enabled = excluded.enabled'
    );
    const statements = featureIds.map((featureId) => upsert.bind(communityId, featureId, enabledIds.has(featureId) ? 1 : 0));
    if (statements.length > 0) {
        await db.batch(statements);
    }
}
