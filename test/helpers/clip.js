// Test helpers for the clip feature.

// Clears the site's clip account without a revoke, so that another account can be saved.
export function clearClipAccount(db) {
    return db.prepare('DELETE FROM clip_account').run();
}

// Returns the row of the site's clip account, or null.
export function clipAccountRow(db) {
    return db.prepare('SELECT * FROM clip_account').first();
}

// Returns the clip_settings row of the community, or null.
export function clipSettingsRow(db, communityId) {
    return db.prepare('SELECT * FROM clip_settings WHERE community_id = ?').bind(communityId).first();
}

// Returns every row of clip_connect_links.
export async function connectLinkRows(db) {
    const { results } = await db.prepare('SELECT * FROM clip_connect_links').all();
    return results;
}

// Makes a connect link end 1 minute ago, so it has expired.
export function expireConnectLinks(db) {
    return db.prepare("UPDATE clip_connect_links SET expires_at = datetime('now', '-1 minutes')").run();
}

// Saves the clip account with this stored text in place of the encrypted tokens.
export function insertClipAccount(db, ciphertext, { twitchUserId = '1', displayName = 'N', broken = 0 } = {}) {
    return db
        .prepare("INSERT INTO clip_account (id, twitch_user_id, twitch_display_name, token_ciphertext, token_broken) VALUES (1, ?, ?, ?, ?)")
        .bind(twitchUserId, displayName, ciphertext, broken)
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
