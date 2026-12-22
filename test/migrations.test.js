import { expect, test } from 'vitest';
import { env } from 'cloudflare:workers';

function insertCommunity(db, id, hash, name = id) {
    return db
        .prepare('INSERT INTO communities (id, name, secret_hash) VALUES (?, ?, ?)')
        .bind(id, name, hash)
        .run();
}

test('a duplicate secret_hash is rejected', async () => {
    const db = env.DB;
    await insertCommunity(db, 'a', 'hash');
    await expect(insertCommunity(db, 'b', 'hash')).rejects.toThrow(/UNIQUE constraint failed: communities\.secret_hash/);
});

test('a community name that another community has, in any case, is rejected', async () => {
    const db = env.DB;
    await insertCommunity(db, 'a', 'hash1', 'Kiwi');
    await expect(insertCommunity(db, 'b', 'hash2', 'kiwi')).rejects.toThrow(/UNIQUE constraint failed: communities\.name/);
});

test('a duplicate community id is rejected', async () => {
    const db = env.DB;
    await insertCommunity(db, 'a', 'hash1');
    await expect(insertCommunity(db, 'a', 'hash2', 'Other name')).rejects.toThrow(/UNIQUE constraint failed: communities\.id/);
});

test('a duplicate (community, num) is rejected, but the same num in another community is fine', async () => {
    const db = env.DB;
    await insertCommunity(db, 'a', 'hash1');
    await insertCommunity(db, 'b', 'hash2');
    const insert = (community, num) => db
        .prepare('INSERT INTO quotes (community_id, num, text) VALUES (?, ?, ?)')
        .bind(community, num, 'text')
        .run();
    await insert('a', 1);
    await insert('b', 1);
    await expect(insert('a', 1)).rejects.toThrow(/UNIQUE constraint failed: quotes\.community_id, quotes\.num/);
});

test('a quote for an unknown community is rejected', async () => {
    const db = env.DB;
    await expect(db.prepare('INSERT INTO quotes (community_id, num, text) VALUES (?, ?, ?)').bind('nope', 1, 'text').run()).rejects.toThrow(/FOREIGN KEY constraint failed/);
});

async function insertUser(db, id, isOwner = 0) {
    await db.prepare('INSERT INTO users (id, is_owner) VALUES (?, ?)').bind(id, isOwner).run();
}

function insertLogin(db, userId, provider = 'twitch', providerUserId = String(userId)) {
    return db
        .prepare("INSERT INTO logins (provider, provider_user_id, user_id, display_name) VALUES (?, ?, ?, 'N')")
        .bind(provider, providerUserId, userId)
        .run();
}

test('users: is_owner is 0 by default', async () => {
    const db = env.DB;
    const { id } = await db.prepare('INSERT INTO users DEFAULT VALUES RETURNING id').first();
    expect((await db.prepare('SELECT is_owner FROM users WHERE id = ?').bind(id).first()).is_owner).toBe(0);
});

test('users: is_owner can be 0 or 1', async () => {
    await insertUser(env.DB, 1, 0);
    await insertUser(env.DB, 2, 1);
    expect((await env.DB.prepare('SELECT COUNT(*) AS total FROM users').first()).total).toBe(2);
});

test('users: is_owner of 2 is rejected', async () => {
    await expect(insertUser(env.DB, 3, 2)).rejects.toThrow(/CHECK constraint failed: .*is_owner IN \(0, 1\)/);
});

test('users: is_owner cannot be null', async () => {
    await expect(insertUser(env.DB, 4, null)).rejects.toThrow(/NOT NULL constraint failed: users\.is_owner/);
});

test('logins: the same ID on two providers is accepted', async () => {
    const db = env.DB;
    await insertUser(db, 1);
    await insertLogin(db, 1, 'twitch', '5');
    await insertLogin(db, 1, 'discord', '5');
    expect((await db.prepare('SELECT COUNT(*) AS total FROM logins').first()).total).toBe(2);
});

test('logins: the same provider and ID twice is rejected', async () => {
    const db = env.DB;
    await insertUser(db, 1);
    await insertUser(db, 2);
    await insertLogin(db, 1, 'twitch', '5');
    await expect(insertLogin(db, 2, 'twitch', '5')).rejects.toThrow(/UNIQUE constraint failed: logins\.provider, logins\.provider_user_id/);
});

test('logins: an unknown provider is rejected', async () => {
    await insertUser(env.DB, 2);
    await expect(insertLogin(env.DB, 2, 'github', '6')).rejects.toThrow(/CHECK constraint failed: .*provider IN \('twitch', 'discord'\)/);
});

test('logins: a login needs a user', async () => {
    await expect(insertLogin(env.DB, 99)).rejects.toThrow(/FOREIGN KEY constraint failed/);
});

async function addRole(db, role) {
    await insertCommunity(db, 'a', 'h');
    await insertUser(db, 1);
    return db.prepare('INSERT INTO community_roles VALUES (?, ?, ?)').bind('a', 1, role).run();
}

test('community_roles: a role of owner is rejected', async () => {
    await expect(addRole(env.DB, 'owner')).rejects.toThrow(/CHECK constraint failed: .*role IN \('admin', 'editor'\)/);
});

test('community_roles: a second role for the same user and community is rejected', async () => {
    const db = env.DB;
    await addRole(db, 'admin');
    await expect(db.prepare("INSERT INTO community_roles VALUES ('a', 1, 'editor')").run()).rejects.toThrow(/UNIQUE constraint failed: community_roles\.community_id, community_roles\.user_id/);
});

function addInvite(db, hash, role, community) {
    return db
        .prepare("INSERT INTO invites (token_hash, role, community_id, expires_at) VALUES (?, ?, ?, '2999-01-01 00:00:00')")
        .bind(hash, role, community)
        .run();
}

test('invites: an owner invite without a community and an editor invite with one are accepted', async () => {
    const db = env.DB;
    await insertCommunity(db, 'a', 'h');
    await addInvite(db, '1', 'owner', null);
    await addInvite(db, '2', 'editor', 'a');
    expect((await db.prepare('SELECT COUNT(*) AS total FROM invites').first()).total).toBe(2);
});

test('invites: an owner invite with a community is rejected', async () => {
    const db = env.DB;
    await insertCommunity(db, 'a', 'h');
    await expect(addInvite(db, '3', 'owner', 'a')).rejects.toThrow(/CHECK constraint failed: .*\(role = 'owner'\) = \(community_id IS NULL\)/);
});

test('invites: an admin invite without a community is rejected', async () => {
    await expect(addInvite(env.DB, '4', 'admin', null)).rejects.toThrow(/CHECK constraint failed: .*\(role = 'owner'\) = \(community_id IS NULL\)/);
});

test('invites: an unknown role is rejected', async () => {
    const db = env.DB;
    await insertCommunity(db, 'a', 'h');
    await expect(addInvite(db, '5', 'superuser', 'a')).rejects.toThrow(/CHECK constraint failed: .*role IN \('owner', 'admin', 'editor'\)/);
});

test('invites: an unknown community is rejected', async () => {
    await expect(addInvite(env.DB, '6', 'editor', 'missing')).rejects.toThrow(/FOREIGN KEY constraint failed/);
});

test('deleting a user deletes their logins, sessions, and roles, and keeps their invites', async () => {
    const db = env.DB;
    await insertCommunity(db, 'a', 'h');
    await insertUser(db, 1, 1);
    await insertUser(db, 2);
    await insertLogin(db, 1);
    await db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ('s', 1, '2999-01-01 00:00:00')").run();
    await db.prepare("INSERT INTO community_roles VALUES ('a', 1, 'admin')").run();
    await db.prepare("INSERT INTO invites (token_hash, role, community_id, created_by, used_by, expires_at) VALUES ('i', 'editor', 'a', 1, 1, '2999-01-01 00:00:00')").run();

    await db.prepare('DELETE FROM users WHERE id = 1').run();

    for (const table of ['sessions', 'logins', 'community_roles']) {
        expect((await db.prepare(`SELECT COUNT(*) AS total FROM ${table}`).first()).total, table).toBe(0);
    }
    const invite = await db.prepare('SELECT created_by, used_by FROM invites').first();
    expect({ ...invite }).toEqual({ created_by: null, used_by: null });
});

test('deleting a community deletes its quotes', async () => {
    const db = env.DB;
    await insertCommunity(db, 'a', 'h1');
    await insertCommunity(db, 'b', 'h2');
    for (const community of ['a', 'b']) {
        await db.prepare('INSERT INTO quotes (community_id, num, text) VALUES (?, 1, ?)').bind(community, 'text').run();
    }
    await db.prepare("DELETE FROM communities WHERE id = 'a'").run();
    const { results } = await db.prepare('SELECT community_id FROM quotes').all();
    expect(results.map((row) => row.community_id)).toEqual(['b']);
});

test('every table with a community_id column deletes its rows with the community', async () => {
    const db = env.DB;
    const { results: tables } = await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT LIKE 'd1_%'").all();
    const checked = [];
    for (const { name } of tables) {
        const { results: columns } = await db.prepare(`PRAGMA table_info(${name})`).all();
        if (!columns.some((column) => column.name === 'community_id')) {
            continue;
        }
        const { results: keys } = await db.prepare(`PRAGMA foreign_key_list(${name})`).all();
        const key = keys.find((entry) => entry.from === 'community_id');
        expect(key?.table, name).toBe('communities');
        expect(key?.on_delete, name).toBe('CASCADE');
        checked.push(name);
    }
    expect(checked).toContain('quotes');
});

test('logins: checked_at is empty for a new login and holds a time', async () => {
    const db = env.DB;
    await insertUser(db, 1);
    await insertLogin(db, 1);
    expect((await db.prepare('SELECT checked_at FROM logins').first()).checked_at).toBe(null);
    await db.prepare("UPDATE logins SET checked_at = '2030-01-01 03:17:00'").run();
    expect((await db.prepare('SELECT checked_at FROM logins').first()).checked_at).toBe('2030-01-01 03:17:00');
});

test('community_features: enabled defaults to 0 and only accepts 0 or 1', async () => {
    const db = env.DB;
    await insertCommunity(db, 'a', 'hash');
    await db.prepare("INSERT INTO community_features (community_id, feature_id) VALUES ('a', 'x')").run();
    expect((await db.prepare("SELECT enabled FROM community_features WHERE feature_id = 'x'").first()).enabled).toBe(0);
    await expect(
        db.prepare("INSERT INTO community_features (community_id, feature_id, enabled) VALUES ('a', 'y', 2)").run()
    ).rejects.toThrow(/CHECK constraint failed/);
});

test('community_features: one row per community and feature, and the community must exist', async () => {
    const db = env.DB;
    await insertCommunity(db, 'a', 'hash');
    const insert = (community) => db
        .prepare("INSERT INTO community_features (community_id, feature_id, enabled) VALUES (?, 'x', 1)")
        .bind(community)
        .run();
    await insert('a');
    await expect(insert('a')).rejects.toThrow(/UNIQUE constraint failed/);
    await expect(insert('nope')).rejects.toThrow(/FOREIGN KEY constraint failed/);
});

test('community_features: deleting a community deletes its rows', async () => {
    const db = env.DB;
    await insertCommunity(db, 'a', 'hash1');
    await insertCommunity(db, 'b', 'hash2');
    await db.prepare("INSERT INTO community_features (community_id, feature_id, enabled) VALUES ('a', 'x', 1), ('b', 'x', 1)").run();
    await db.prepare("DELETE FROM communities WHERE id = 'a'").run();
    const { results } = await db.prepare('SELECT community_id FROM community_features').all();
    expect(results).toEqual([{ community_id: 'b' }]);
});

test('communities: a Twitch channel ID can belong to one community only, and many communities can have none', async () => {
    const db = env.DB;
    await insertCommunity(db, 'a', 'h1');
    await insertCommunity(db, 'b', 'h2');
    await insertCommunity(db, 'c', 'h3');
    const set = (id, channelId) => db.prepare('UPDATE communities SET twitch_channel_id = ?, twitch_channel_name = ? WHERE id = ?').bind(channelId, channelId && `Channel ${channelId}`, id).run();
    await set('a', '10');
    await expect(set('b', '10')).rejects.toThrow(/UNIQUE constraint failed: communities\.twitch_channel_id/);
    await set('b', '11');
    expect((await db.prepare('SELECT COUNT(*) AS total FROM communities WHERE twitch_channel_id IS NULL').first()).total).toBe(1);
});

test('communities: the Twitch channel ID and name are both set or both empty', async () => {
    const db = env.DB;
    await insertCommunity(db, 'a', 'h1');
    const set = (id, name) => db.prepare("UPDATE communities SET twitch_channel_id = ?, twitch_channel_name = ? WHERE id = 'a'").bind(id, name).run();
    await expect(set('10', null)).rejects.toThrow(/CHECK constraint failed/);
    await expect(set(null, 'Name')).rejects.toThrow(/CHECK constraint failed/);
    await set('10', 'Name');
    await set(null, null);
});

test('clip_settings: duration must be 5 to 60 and defaults to 30', async () => {
    const db = env.DB;
    await insertCommunity(db, 'a', 'hash1');
    const insert = (duration) => db.prepare('INSERT INTO clip_settings (community_id, duration) VALUES (?, ?)').bind('a', duration).run();
    await expect(insert(4)).rejects.toThrow(/CHECK constraint failed/);
    await expect(insert(61)).rejects.toThrow(/CHECK constraint failed/);
    await db.prepare("INSERT INTO clip_settings (community_id) VALUES ('a')").run();
    expect(await db.prepare("SELECT duration FROM clip_settings WHERE community_id = 'a'").first('duration')).toBe(30);
});

test('clip_settings: viewer_titles must be 0 or 1 and defaults to 1', async () => {
    const db = env.DB;
    await insertCommunity(db, 'a', 'hash1');
    await expect(db.prepare("INSERT INTO clip_settings (community_id, viewer_titles) VALUES ('a', 2)").run()).rejects.toThrow(/CHECK constraint failed/);
    await db.prepare("INSERT INTO clip_settings (community_id) VALUES ('a')").run();
    expect(await db.prepare("SELECT viewer_titles FROM clip_settings WHERE community_id = 'a'").first('viewer_titles')).toBe(1);
});

test('clip_settings: forbidden must be 0 or 1 and defaults to 0', async () => {
    const db = env.DB;
    await insertCommunity(db, 'a', 'hash1');
    await expect(db.prepare("INSERT INTO clip_settings (community_id, forbidden) VALUES ('a', 2)").run()).rejects.toThrow(/CHECK constraint failed/);
    await db.prepare("INSERT INTO clip_settings (community_id) VALUES ('a')").run();
    expect(await db.prepare("SELECT forbidden FROM clip_settings WHERE community_id = 'a'").first('forbidden')).toBe(0);
});

test('clip_account: it holds one row at most, and every account column is required', async () => {
    const db = env.DB;
    const insert = (id) => db
        .prepare("INSERT INTO clip_account (id, twitch_user_id, twitch_display_name, token_ciphertext) VALUES (?, '1', 'N', 'x')")
        .bind(id)
        .run();
    await expect(insert(2)).rejects.toThrow(/CHECK constraint failed/);
    await insert(1);
    await expect(insert(1)).rejects.toThrow(/UNIQUE constraint failed: clip_account\.id/);
    for (const column of ['twitch_user_id', 'twitch_display_name', 'token_ciphertext']) {
        await expect(db.prepare(`UPDATE clip_account SET ${column} = NULL`).run(), column).rejects.toThrow(/NOT NULL constraint failed/);
    }
});

test('clip_account: token_broken must be 0 or 1 and defaults to 0', async () => {
    const db = env.DB;
    await db.prepare("INSERT INTO clip_account (id, twitch_user_id, twitch_display_name, token_ciphertext) VALUES (1, '1', 'N', 'x')").run();
    expect(await db.prepare('SELECT token_broken FROM clip_account').first('token_broken')).toBe(0);
    await expect(db.prepare('UPDATE clip_account SET token_broken = 2').run()).rejects.toThrow(/CHECK constraint failed/);
});

test('clip_connect_links: the token hash is unique, the user is required, and deleting the user deletes the link', async () => {
    const db = env.DB;
    const { id } = await db.prepare('INSERT INTO users (is_owner) VALUES (1) RETURNING id').first();
    const insert = (hash, userId) => db
        .prepare("INSERT INTO clip_connect_links (token_hash, user_id, expires_at) VALUES (?, ?, datetime('now', '+5 minutes'))")
        .bind(hash, userId)
        .run();
    await insert('hash', id);
    await expect(insert('hash', id)).rejects.toThrow(/UNIQUE constraint failed: clip_connect_links\.token_hash/);
    await expect(insert('other', 999999)).rejects.toThrow(/FOREIGN KEY constraint failed/);
    await expect(db.prepare("INSERT INTO clip_connect_links (token_hash, user_id) VALUES ('x', ?)").bind(id).run()).rejects.toThrow(/NOT NULL constraint failed/);
    await db.prepare('DELETE FROM users WHERE id = ?').bind(id).run();
    expect(await db.prepare('SELECT COUNT(*) AS n FROM clip_connect_links').first('n')).toBe(0);
});

const migrationQueries = (prefix) => env.TEST_MIGRATIONS.find((item) => item.name.startsWith(prefix)).queries;

// Goes back to the clip tables as migration 0004 made them.
async function restoreClipTablesOf0004(db) {
    await db.prepare('DROP TABLE clip_account').run();
    await db.prepare('DROP TABLE clip_connect_links').run();
    await db.prepare('DROP TABLE clip_settings').run();
    await db.prepare(migrationQueries('0004').find((query) => query.includes('CREATE TABLE clip_settings'))).run();
}

test('migration 0005 keeps the clip length and title setting, adds forbidden, and deletes the saved clips', async () => {
    const db = env.DB;
    await restoreClipTablesOf0004(db);

    await insertCommunity(db, 'a', 'hash1');
    await insertCommunity(db, 'b', 'hash2');
    await db.prepare("INSERT INTO clip_settings (community_id, duration, viewer_titles) VALUES ('a', 12, 0), ('b', 45, 1)").run();
    await db.prepare("INSERT INTO clips (community_id, clip_id) VALUES ('a', 'x'), ('b', 'y')").run();

    for (const query of migrationQueries('0005')) {
        await db.prepare(query).run();
    }

    const { results } = await db.prepare('SELECT community_id, duration, viewer_titles, forbidden FROM clip_settings ORDER BY community_id').all();
    expect(results).toEqual([
        { community_id: 'a', duration: 12, viewer_titles: 0, forbidden: 0 },
        { community_id: 'b', duration: 45, viewer_titles: 1, forbidden: 0 },
    ]);
    expect(await db.prepare('SELECT COUNT(*) AS n FROM clip_account').first('n')).toBe(0);
    expect(await db.prepare('SELECT COUNT(*) AS n FROM clips').first('n')).toBe(0);
});

test('clips: a duplicate (community, clip) is rejected, and deleting the community deletes its clips and settings', async () => {
    const db = env.DB;
    await insertCommunity(db, 'a', 'hash1');
    await db.prepare("INSERT INTO clip_settings (community_id) VALUES ('a')").run();
    const insert = () => db.prepare("INSERT INTO clips (community_id, clip_id) VALUES ('a', 'x')").run();
    await insert();
    await expect(insert()).rejects.toThrow(/UNIQUE constraint failed: clips\.community_id, clips\.clip_id/);
    await db.prepare("DELETE FROM communities WHERE id = 'a'").run();
    expect(await db.prepare('SELECT COUNT(*) AS n FROM clips').first('n')).toBe(0);
    expect(await db.prepare('SELECT COUNT(*) AS n FROM clip_settings').first('n')).toBe(0);
});

test('clips: a clip for an unknown community is rejected', async () => {
    await expect(env.DB.prepare("INSERT INTO clips (community_id, clip_id) VALUES ('nope', 'x')").run()).rejects.toThrow(/FOREIGN KEY constraint failed/);
});

test('migration 0006 drops the old clip account columns and keeps the settings, the CHECKs, and the cascade', async () => {
    const db = env.DB;
    await restoreClipTablesOf0004(db);

    await insertCommunity(db, 'a', 'hash1');
    await insertCommunity(db, 'b', 'hash2');
    await db.prepare("INSERT INTO clip_settings (community_id, duration, viewer_titles, twitch_user_id, twitch_display_name, token_ciphertext, token_problem, checked_at) VALUES ('a', 12, 0, '1', 'N', 'x', 'token', 'now')").run();
    await db.prepare("INSERT INTO clip_settings (community_id, duration, viewer_titles) VALUES ('b', 45, 1)").run();

    for (const query of [...migrationQueries('0005'), ...migrationQueries('0006')]) {
        await db.prepare(query).run();
    }

    const { results } = await db.prepare('SELECT community_id, duration, viewer_titles, forbidden FROM clip_settings ORDER BY community_id').all();
    expect(results).toEqual([
        { community_id: 'a', duration: 12, viewer_titles: 0, forbidden: 0 },
        { community_id: 'b', duration: 45, viewer_titles: 1, forbidden: 0 },
    ]);
    const { results: columns } = await db.prepare('PRAGMA table_info(clip_settings)').all();
    expect(columns.map((column) => column.name)).toEqual(['community_id', 'duration', 'viewer_titles', 'forbidden']);
    expect(await db.prepare("SELECT name FROM sqlite_master WHERE name = 'clip_settings_new'").first()).toBe(null);

    await insertCommunity(db, 'c', 'hash3');
    const insert = (column, value) => db.prepare(`INSERT INTO clip_settings (community_id, ${column}) VALUES ('c', ?)`).bind(value).run();
    await expect(insert('duration', 4)).rejects.toThrow(/CHECK constraint failed/);
    await expect(insert('viewer_titles', 2)).rejects.toThrow(/CHECK constraint failed/);
    await expect(insert('forbidden', 2)).rejects.toThrow(/CHECK constraint failed/);
    await db.prepare("DELETE FROM communities WHERE id = 'a'").run();
    expect(await db.prepare('SELECT COUNT(*) AS n FROM clip_settings').first('n')).toBe(1);
});

// The D1 dashboard console can join the lines of a pasted file with spaces.
const joinLines = (query) => query.replace(/\n/g, ' ');

test('migration 0008 repairs the default uwu lists even when its lines are joined, and keeps the CHECKs', async () => {
    const db = env.DB;
    await insertCommunity(db, 'a', 'hash1');
    const addDefaultRow = async () => {
        await db.prepare("INSERT INTO uwu_settings (community_id) VALUES ('a')").run();
        return db.prepare('SELECT * FROM uwu_settings').first();
    };

    // Run 0007 with its line breaks to get the expected defaults.
    await db.prepare('DROP TABLE uwu_settings').run();
    await db.prepare(migrationQueries('0007')[0]).run();
    const expected = await addDefaultRow();
    expect(expected.keep_words.split('\n')).toHaveLength(17);

    // Run 0008 with joined lines. It deletes the saved row.
    for (const query of migrationQueries('0008')) {
        await db.prepare(joinLines(query)).run();
    }
    expect(await db.prepare('SELECT COUNT(*) AS n FROM uwu_settings').first('n')).toBe(0);
    expect(await addDefaultRow()).toEqual(expected);

    // Try values outside each limit.
    const wrongValues = [
        'face_chance = 101', 'action_chance = 101', 'uwu_chance = 101',
        'min_punctuation = 0', 'max_punctuation = 11', 'min_punctuation = 6, max_punctuation = 5',
    ];
    for (const wrongValue of wrongValues) {
        await expect(db.prepare(`UPDATE uwu_settings SET ${wrongValue}`).run(), wrongValue).rejects.toThrow(/CHECK constraint failed/);
    }
});
