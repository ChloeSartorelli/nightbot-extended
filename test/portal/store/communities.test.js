import { describe, expect, test } from 'vitest';
import { env } from 'cloudflare:workers';
import { makeUser } from '../../helpers/users.js';
import { count } from '../../helpers/portal.js';
import { sha256Hex } from '../../../src/crypto.js';
import { SLUG_PATTERN } from '../../../src/portal/slugs.js';
import {
    MAX_NAME_LENGTH,
    clearTwitchChannel,
    cleanName,
    createCommunity,
    deleteCommunity,
    getCommunity,
    getTwitchChannel,
    listCommunities,
    listCommunitiesFor,
    listTwitchChannels,
    renameCommunity,
    rotateSecret,
    twitchChannelNameStatements,
    setTwitchChannel,
    slugFromName,
} from '../../../src/portal/store/communities.js';

// Adds a community with a chosen ID, with plain SQL.
async function insertCommunity(db, id, name = id) {
    await db.prepare("INSERT INTO communities (id, name, secret_hash) VALUES (?, ?, ?)").bind(id, name, `hash-for-${id}`).run();
}

async function storedHash(db, id) {
    return db.prepare('SELECT secret_hash FROM communities WHERE id = ?').bind(id).first('secret_hash');
}

test('createCommunity returns a 64-character hex secret and stores only its hash', async () => {
    const db = env.DB;
    const { id, secret } = await createCommunity(db, 'Main');
    expect(id).toBe('main');
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    expect(await storedHash(db, id)).toBe(await sha256Hex(secret));
    const dump = JSON.stringify((await db.prepare('SELECT * FROM communities').all()).results);
    expect(dump).not.toContain(secret);
    expect(await getCommunity(db, id)).toEqual({ id: 'main', name: 'Main' });
});

test('createCommunity makes the ID from the cleaned name', async () => {
    const { id } = await createCommunity(env.DB, '  My   Māori Channel! ');
    expect(id).toBe('my-maori-channel');
    expect((await getCommunity(env.DB, id)).name).toBe('My Māori Channel!');
});

test('createCommunity rejects bad names', async () => {
    const db = env.DB;
    for (const name of ['', '   ', 'x'.repeat(101), undefined]) {
        const result = await createCommunity(db, name);
        expect(result.error, `name: ${name}`).toEqual(expect.any(String));
        expect(result.id, `name: ${name}`).toBeUndefined();
    }
    expect((await listCommunities(db)).length).toBe(0);
});

test('createCommunity adds a number to an ID that is taken', async () => {
    const db = env.DB;
    const ids = [];
    for (const name of ['Same Slug', 'Same-Slug', 'same slug!']) {
        ids.push((await createCommunity(db, name)).id);
    }
    expect(ids).toEqual(['same-slug', 'same-slug-2', 'same-slug-3']);
});

test('createCommunity adds a number when a differently named community has the ID', async () => {
    const db = env.DB;
    await insertCommunity(db, 'my-channel', 'Something else');
    expect((await createCommunity(db, 'My Channel')).id).toBe('my-channel-2');
});

test('createCommunity does not mix up IDs that only start the same', async () => {
    const db = env.DB;
    await insertCommunity(db, 'my-channel-extra');
    await insertCommunity(db, 'my-channels');
    expect((await createCommunity(db, 'My Channel')).id).toBe('my-channel');
});

test('createCommunity fills a gap in the numbers', async () => {
    const db = env.DB;
    await insertCommunity(db, 'a');
    await insertCommunity(db, 'a-3');
    expect((await createCommunity(db, 'A!')).id).toBe('a-2');
    expect((await createCommunity(db, 'A?')).id).toBe('a-4');
});

test('createCommunity keeps a long ID within the limit when it adds a number', async () => {
    const db = env.DB;
    const first = await createCommunity(db, 'a'.repeat(60));
    const second = await createCommunity(db, 'a'.repeat(59));
    expect(first.id).toBe('a'.repeat(29));
    expect(second.id).toBe(`${'a'.repeat(29)}-2`);
    expect(SLUG_PATTERN.test(second.id)).toBe(true);
});

test('createCommunity rejects a name that is taken, in any case', async () => {
    const db = env.DB;
    await createCommunity(db, 'Kiwi Streams');
    for (const name of ['Kiwi Streams', 'kiwi streams', 'KIWI  STREAMS ']) {
        const result = await createCommunity(db, name);
        expect(result.error, name).toBe('A community with that name already exists.');
        expect(result.id, name).toBeUndefined();
    }
    expect((await listCommunities(db)).length).toBe(1);
});

test('createCommunity can reuse the name of a deleted community', async () => {
    const db = env.DB;
    await createCommunity(db, 'Kiwi');
    await deleteCommunity(db, 'kiwi');
    expect((await createCommunity(db, 'kiwi')).id).toBe('kiwi');
});

// Wraps a database so that `race(values)` runs just before the first statement that starts with `sqlStart`.
// `values` are the statement's bound values.
function racingDb(real, sqlStart, race) {
    let raced = false;
    return {
        prepare(sql) {
            return {
                bind(...values) {
                    const statement = real.prepare(sql).bind(...values);
                    if (raced || !sql.startsWith(sqlStart)) {
                        return statement;
                    }
                    return {
                        run: async () => {
                            raced = true;
                            await race(values);
                            return statement.run();
                        },
                    };
                },
            };
        },
    };
}

test('createCommunity tries the next ID when another request takes the ID first', async () => {
    const real = env.DB;
    const db = racingDb(real, 'INSERT INTO communities', (values) => insertCommunity(real, values[0], 'Other'));
    const { id } = await createCommunity(db, 'Race');
    expect(id).toBe('race-2');
    expect((await getCommunity(real, 'race')).name).toBe('Other');
    expect((await getCommunity(real, 'race-2')).name).toBe('Race');
});

test('createCommunity returns the name error when another request takes the name first', async () => {
    const real = env.DB;
    const db = racingDb(real, 'INSERT INTO communities', () => insertCommunity(real, 'racer', 'Race'));
    const result = await createCommunity(db, 'race');
    expect(result.error).toBe('A community with that name already exists.');
    expect((await listCommunities(real)).map((c) => c.id)).toEqual(['racer']);
});

test('createCommunity gives up with an error when every ID is taken', async () => {
    const db = env.DB;
    await insertCommunity(db, 'busy');
    for (let n = 2; n <= 99; n++) {
        await insertCommunity(db, `busy-${n}`);
    }
    const result = await createCommunity(db, 'Busy!');
    expect(result.error).toBe('The portal could not make an ID from that name. Try a different name.');
    expect(result.id).toBeUndefined();
    expect((await listCommunities(db)).length).toBe(99);
});

describe('slugFromName', () => {
    test.each([
        ['My Channel', 'my-channel'],
        ['Māori Café Ünïcode', 'maori-cafe-unicode'],
        ['  Hello,   World!!  ', 'hello-world'],
        ['--a__b..c--', 'a-b-c'],
        ['Room 101', 'room-101'],
        ['🎉🎉', 'community'],
        ['日本語', 'community'],
        ['', 'community'],
        ['---', 'community'],
    ])('%j becomes %j', (name, expected) => {
        expect(slugFromName(name)).toBe(expected);
    });

    test('cuts a long name to leave room for a suffix, without a trailing hyphen', () => {
        expect(slugFromName('a'.repeat(100))).toBe('a'.repeat(29));
        // The cut falls just after a hyphen.
        expect(slugFromName(`${'a'.repeat(28)} bbbb`)).toBe('a'.repeat(28));
    });

    test('always returns a valid slug that has room for "-99"', () => {
        const names = ['Ünï Çödé', '!!!', 'x'.repeat(100), 'a b '.repeat(30), '🎉 party', 'İstanbul', 'ﬁne ﬂour', '\u0000'];
        for (const name of names) {
            const slug = slugFromName(name);
            expect(SLUG_PATTERN.test(`${slug}-99`), JSON.stringify(name)).toBe(true);
            expect(slug.startsWith('-') || slug.endsWith('-'), JSON.stringify(name)).toBe(false);
        }
    });
});

test('cleanName trims and collapses whitespace', () => {
    expect(cleanName('  My   Channel \n')).toBe('My Channel');
    expect(cleanName('')).toBe(null);
    expect(cleanName('🎉'.repeat(100))).toBe('🎉'.repeat(100));
    expect(cleanName('🎉'.repeat(101))).toBe(null);
});

test('cleanName gives the NFC form, so a name typed either way matches', () => {
    expect(cleanName('Ma\u0304ori')).toBe('M\u0101ori');
});

test('renameCommunity changes the name only', async () => {
    const db = env.DB;
    const { secret } = await createCommunity(db, 'Main');
    expect(await renameCommunity(db, 'main', 'Renamed')).toEqual({ name: 'Renamed' });
    expect(await getCommunity(db, 'main')).toEqual({ id: 'main', name: 'Renamed' });
    expect(await storedHash(db, 'main')).toBe(await sha256Hex(secret));
    expect(await renameCommunity(db, 'missing', 'x')).toEqual({ notFound: true });
});

test('renameCommunity cleans the name itself and rejects bad names', async () => {
    const db = env.DB;
    await insertCommunity(db, 'main', 'Main');
    expect(await renameCommunity(db, 'main', '  Two   words ')).toEqual({ name: 'Two words' });
    for (const name of ['', '   ', 'x'.repeat(MAX_NAME_LENGTH + 1), undefined]) {
        expect((await renameCommunity(db, 'main', name)).error, String(name)).toEqual(expect.any(String));
    }
    expect((await getCommunity(db, 'main')).name).toBe('Two words');
});

test('renameCommunity rejects a name that another community has, in any case', async () => {
    const db = env.DB;
    await insertCommunity(db, 'a', 'Alpha');
    await insertCommunity(db, 'b', 'Beta');
    for (const name of ['Alpha', 'alpha', ' ALPHA ']) {
        expect((await renameCommunity(db, 'b', name)).error, name).toBe('A community with that name already exists.');
    }
    expect((await getCommunity(db, 'b')).name).toBe('Beta');
});

test('renameCommunity accepts the same name or a case change of it', async () => {
    const db = env.DB;
    await insertCommunity(db, 'a', 'kiwi');
    expect(await renameCommunity(db, 'a', 'kiwi')).toEqual({ name: 'kiwi' });
    expect(await renameCommunity(db, 'a', 'Kiwi')).toEqual({ name: 'Kiwi' });
    expect((await getCommunity(db, 'a')).name).toBe('Kiwi');
});

test('renameCommunity returns the name error when another request takes the name first', async () => {
    const real = env.DB;
    await insertCommunity(real, 'a', 'Alpha');
    const db = racingDb(real, 'UPDATE communities', () => insertCommunity(real, 'racer', 'Race'));
    expect((await renameCommunity(db, 'a', 'race')).error).toBe('A community with that name already exists.');
    expect((await getCommunity(real, 'a')).name).toBe('Alpha');
});

test('rotateSecret replaces the secret', async () => {
    const db = env.DB;
    const created = await createCommunity(db, 'Main');
    const rotated = await rotateSecret(db, 'main');
    expect(rotated.secret).toMatch(/^[0-9a-f]{64}$/);
    expect(rotated.secret).not.toBe(created.secret);
    expect(await storedHash(db, 'main')).toBe(await sha256Hex(rotated.secret));
    expect(await rotateSecret(db, 'missing')).toBe(null);
});

test('deleteCommunity cascades to quotes, roles, and invites', async () => {
    const db = env.DB;
    await insertCommunity(db, 'a', 'A');
    await insertCommunity(db, 'b', 'B');
    const user = await makeUser(db, 'twitch', '1', 'Night');
    for (const id of ['a', 'b']) {
        await db.prepare("INSERT INTO quotes (community_id, num, text) VALUES (?, 1, 'q')").bind(id).run();
        await db.prepare("INSERT INTO community_roles VALUES (?, ?, 'editor')").bind(id, user.id).run();
        await db.prepare("INSERT INTO invites (token_hash, role, community_id, expires_at) VALUES (?, 'editor', ?, '2999-01-01 00:00:00')").bind(`hash-${id}`, id).run();
    }

    await deleteCommunity(db, 'a');

    for (const table of ['quotes', 'community_roles', 'invites']) {
        const { results } = await db.prepare(`SELECT community_id AS id FROM ${table}`).all();
        expect(results.map((row) => row.id), table).toEqual(['b']);
    }
    expect(await getCommunity(db, 'a')).toBe(null);
    expect((await db.prepare('SELECT COUNT(*) AS total FROM users').first()).total).toBe(1);
});

test('listCommunitiesFor returns all for owners and only role communities for others', async () => {
    const db = env.DB;
    await insertCommunity(db, 'a', 'Alpha');
    await insertCommunity(db, 'b', 'Beta');
    const user = await makeUser(db, 'twitch', '1', 'Night');
    await db.prepare("INSERT INTO community_roles VALUES ('b', ?, 'editor')").bind(user.id).run();

    const owner = { userId: user.id, isOwner: true, roles: new Map() };
    expect((await listCommunitiesFor(db, owner)).map((c) => c.id)).toEqual(['a', 'b']);
    const member = { userId: user.id, isOwner: false, roles: new Map([['b', 'editor']]) };
    expect((await listCommunitiesFor(db, member)).map((c) => c.id)).toEqual(['b']);
});

test('deleteCommunity deletes users who then have no owner flag and no role, and their unused invites', async () => {
    const db = env.DB;
    await insertCommunity(db, 'a', 'A');
    await insertCommunity(db, 'b', 'B');
    const onlyA = await makeUser(db, 'twitch', '1', 'OnlyA');
    const both = await makeUser(db, 'twitch', '2', 'Both');
    const owner = await makeUser(db, 'twitch', '3', 'Owner', { owner: true });
    await db.prepare("INSERT INTO community_roles VALUES ('a', ?, 'admin')").bind(onlyA.id).run();
    await db.prepare("INSERT INTO community_roles VALUES ('a', ?, 'editor')").bind(both.id).run();
    await db.prepare("INSERT INTO community_roles VALUES ('b', ?, 'editor')").bind(both.id).run();
    await db.prepare("INSERT INTO community_roles VALUES ('a', ?, 'editor')").bind(owner.id).run();
    await db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ('s', ?, '2999-01-01 00:00:00')").bind(onlyA.id).run();
    // Invites for community b from the user who is deleted, and from one who stays.
    const insert = "INSERT INTO invites (token_hash, role, community_id, created_by, expires_at) VALUES (?, 'editor', 'b', ?, '2999-01-01 00:00:00')";
    await db.prepare(insert).bind('from-deleted', onlyA.id).run();
    await db.prepare(insert).bind('from-kept', both.id).run();

    await deleteCommunity(db, 'a');

    const { results } = await db.prepare('SELECT user_id FROM logins ORDER BY user_id').all();
    expect(results.map((row) => row.user_id)).toEqual([both.id, owner.id]);
    expect((await db.prepare('SELECT COUNT(*) AS total FROM sessions').first()).total).toBe(0);
    const invites = await db.prepare('SELECT token_hash FROM invites').all();
    expect(invites.results.map((row) => row.token_hash)).toEqual(['from-kept']);
});

describe('Twitch channel', () => {
    function setChannelColumns(db, id, channelId, name) {
        return db
            .prepare('UPDATE communities SET twitch_channel_id = ?, twitch_channel_name = ? WHERE id = ?')
            .bind(channelId, name, id)
            .run();
    }

    test('getTwitchChannel returns null without a channel or a community, and { id, name } with one', async () => {
        await insertCommunity(env.DB, 'a');
        expect(await getTwitchChannel(env.DB, 'a')).toBe(null);
        expect(await getTwitchChannel(env.DB, 'missing')).toBe(null);
        await setChannelColumns(env.DB, 'a', '10', 'Chan');
        expect(await getTwitchChannel(env.DB, 'a')).toEqual({ id: '10', name: 'Chan' });
    });

    test('setTwitchChannel stores the channel', async () => {
        await insertCommunity(env.DB, 'a');
        expect(await setTwitchChannel(env.DB, 'a', { id: '10', name: 'Chan' })).toEqual({ status: 'saved' });
        expect(await getTwitchChannel(env.DB, 'a')).toEqual({ id: '10', name: 'Chan' });
    });

    test('setTwitchChannel can replace the channel and can set the same channel again', async () => {
        await insertCommunity(env.DB, 'a');
        await setTwitchChannel(env.DB, 'a', { id: '10', name: 'Chan' });
        expect(await setTwitchChannel(env.DB, 'a', { id: '10', name: 'Chan' })).toEqual({ status: 'saved' });
        expect(await setTwitchChannel(env.DB, 'a', { id: '11', name: 'Other' })).toEqual({ status: 'saved' });
        expect(await getTwitchChannel(env.DB, 'a')).toEqual({ id: '11', name: 'Other' });
    });

    test('setTwitchChannel reports the community that has the channel, and changes nothing', async () => {
        await insertCommunity(env.DB, 'a', 'Alpha');
        await insertCommunity(env.DB, 'b', 'Beta');
        await setTwitchChannel(env.DB, 'a', { id: '10', name: 'Chan' });
        expect(await setTwitchChannel(env.DB, 'b', { id: '10', name: 'Chan' })).toEqual({ status: 'taken', takenBy: { id: 'a', name: 'Alpha' } });
        expect(await getTwitchChannel(env.DB, 'b')).toBe(null);
    });

    test('setTwitchChannel reports a community that does not exist', async () => {
        expect(await setTwitchChannel(env.DB, 'missing', { id: '10', name: 'Chan' })).toEqual({ status: 'notFound' });
    });

    test('setTwitchChannel runs the extra statements in the same batch as the update', async () => {
        await insertCommunity(env.DB, 'a');
        await insertCommunity(env.DB, 'gone');
        const extra = [env.DB.prepare("DELETE FROM communities WHERE id = 'gone'")];
        expect(await setTwitchChannel(env.DB, 'a', { id: '10', name: 'Chan' }, extra)).toEqual({ status: 'saved' });
        expect(await getCommunity(env.DB, 'gone')).toBe(null);
    });

    test('setTwitchChannel runs the extra statements even when the change is refused', async () => {
        await insertCommunity(env.DB, 'a');
        await insertCommunity(env.DB, 'b');
        await insertCommunity(env.DB, 'gone');
        await setTwitchChannel(env.DB, 'a', { id: '10', name: 'Chan' });
        const extra = [env.DB.prepare("DELETE FROM communities WHERE id = 'gone'")];
        expect(await setTwitchChannel(env.DB, 'b', { id: '10', name: 'Chan' }, extra)).toMatchObject({ status: 'taken' });
        expect(await getCommunity(env.DB, 'gone')).toBe(null);
    });

    test('clearTwitchChannel runs the extra statements in the same batch as the update', async () => {
        await insertCommunity(env.DB, 'a');
        await insertCommunity(env.DB, 'gone');
        await setTwitchChannel(env.DB, 'a', { id: '10', name: 'Chan' });
        const extra = [env.DB.prepare("DELETE FROM communities WHERE id = 'gone'")];
        await clearTwitchChannel(env.DB, 'a', extra);
        expect(await getTwitchChannel(env.DB, 'a')).toBe(null);
        expect(await getCommunity(env.DB, 'gone')).toBe(null);
    });

    test('clearTwitchChannel removes the channel and lets another community take it', async () => {
        await insertCommunity(env.DB, 'a');
        await insertCommunity(env.DB, 'b');
        await setTwitchChannel(env.DB, 'a', { id: '10', name: 'Chan' });
        await clearTwitchChannel(env.DB, 'a');
        expect(await getTwitchChannel(env.DB, 'a')).toBe(null);
        expect(await setTwitchChannel(env.DB, 'b', { id: '10', name: 'Chan' })).toEqual({ status: 'saved' });
    });

    test('listTwitchChannels returns the channels ordered by ID, up to the limit, and skips communities without one', async () => {
        for (const id of ['a', 'b', 'c', 'd']) {
            await insertCommunity(env.DB, id);
        }
        await setChannelColumns(env.DB, 'a', '3', 'A');
        await setChannelColumns(env.DB, 'b', '1', 'B');
        await setChannelColumns(env.DB, 'c', '2', 'C');
        expect(await listTwitchChannels(env.DB, { limit: 10 })).toEqual([
            { id: '1', name: 'B' },
            { id: '2', name: 'C' },
            { id: '3', name: 'A' },
        ]);
        expect(await listTwitchChannels(env.DB, { limit: 1 })).toEqual([{ id: '1', name: 'B' }]);
    });

    test('twitchChannelNameStatements renames only the channels in the map when they run in a batch', async () => {
        await insertCommunity(env.DB, 'a');
        await insertCommunity(env.DB, 'b');
        await setChannelColumns(env.DB, 'a', '1', 'Old');
        await setChannelColumns(env.DB, 'b', '2', 'Untouched');
        await env.DB.batch(twitchChannelNameStatements(env.DB, new Map([['1', 'New'], ['99', 'No such channel']])));
        expect(await getTwitchChannel(env.DB, 'a')).toEqual({ id: '1', name: 'New' });
        expect(await getTwitchChannel(env.DB, 'b')).toEqual({ id: '2', name: 'Untouched' });
    });

    test('twitchChannelNameStatements gives no statements for no names', () => {
        expect(twitchChannelNameStatements(env.DB, new Map())).toEqual([]);
    });

    test('setTwitchChannel does not let a channel belong to two communities, even when both set it at once', async () => {
        await insertCommunity(env.DB, 'a', 'Alpha');
        await insertCommunity(env.DB, 'b', 'Beta');
        const results = await Promise.all([
            setTwitchChannel(env.DB, 'a', { id: '10', name: 'Chan' }),
            setTwitchChannel(env.DB, 'b', { id: '10', name: 'Chan' }),
        ]);
        expect(results.filter((result) => result.status === 'saved')).toHaveLength(1);
        expect(results.filter((result) => result.status === 'taken')).toHaveLength(1);
        expect(await count(env, 'communities', 'twitch_channel_id = ?', '10')).toBe(1);
    });
});
