// Test helpers for the clip feature.

// Clears the account of the community without a revoke, so that another account can be saved.
export function clearClipAccount(db, communityId) {
    return db
        .prepare('UPDATE clip_settings SET token_ciphertext = NULL, twitch_user_id = NULL, twitch_display_name = NULL, checked_at = NULL WHERE community_id = ?')
        .bind(communityId)
        .run();
}

// Wraps a database so that `prepare()` throws for any SQL that starts with `sqlPrefix`.
export function failingDb(db, sqlPrefix) {
    return new Proxy(db, {
        get(target, name) {
            if (name === 'prepare') {
                return (sql) => {
                    if (sql.startsWith(sqlPrefix)) {
                        throw new Error('D1 is down');
                    }
                    return target.prepare(sql);
                };
            }
            const value = target[name];
            return typeof value === 'function' ? value.bind(target) : value;
        },
    });
}
