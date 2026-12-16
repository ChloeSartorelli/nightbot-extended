import { expect, test } from 'vitest';
import { env } from 'cloudflare:workers';
import { makeUser } from '../../helpers/users.js';
import { sha256Hex } from '../../../src/crypto.js';
import {
    MAX_NAME_LENGTH,
    cleanName,
    createCommunity,
    deleteCommunity,
    getCommunity,
    listCommunities,
    listCommunitiesFor,
    renameCommunity,
    rotateSecret,
} from '../../../src/portal/store/communities.js';

async function storedHash(db, id) {
    return db.prepare('SELECT secret_hash FROM communities WHERE id = ?').bind(id).first('secret_hash');
}

test('createCommunity returns a 64-character hex secret and stores only its hash', async () => {
    const db = env.DB;
    const { secret } = await createCommunity(db, 'main', 'Main');
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    expect(await storedHash(db, 'main')).toBe(await sha256Hex(secret));
    const dump = JSON.stringify((await db.prepare('SELECT * FROM communities').all()).results);
    expect(dump).not.toContain(secret);
    expect(await getCommunity(db, 'main')).toEqual({ id: 'main', name: 'Main' });
});

test('createCommunity rejects bad IDs and names, and duplicates', async () => {
    const db = env.DB;
    for (const id of ['', 'UPPER', 'has space', 'a_b', 'a'.repeat(33), '../x']) {
        const result = await createCommunity(db, id, 'Name');
        expect(result.error, `id: ${id}`).toEqual(expect.any(String));
        expect(result.field, `id: ${id}`).toBe('id');
    }
    for (const name of ['', '   ', 'x'.repeat(101), undefined]) {
        const result = await createCommunity(db, 'ok', name);
        expect(result.error, `name: ${name}`).toEqual(expect.any(String));
        expect(result.field, `name: ${name}`).toBe('name');
    }
    expect((await listCommunities(db)).length).toBe(0);

    await createCommunity(db, 'ok', 'Name');
    const duplicate = await createCommunity(db, 'ok', 'Other');
    expect(duplicate.error).toEqual(expect.any(String));
    expect(duplicate.field).toBe('id');
});

test('cleanName trims and collapses whitespace', () => {
    expect(cleanName('  My   Channel \n')).toBe('My Channel');
    expect(cleanName('')).toBe(null);
    expect(cleanName('🎉'.repeat(100))).toBe('🎉'.repeat(100));
    expect(cleanName('🎉'.repeat(101))).toBe(null);
});

test('renameCommunity changes the name only', async () => {
    const db = env.DB;
    const { secret } = await createCommunity(db, 'main', 'Main');
    expect(await renameCommunity(db, 'main', 'Renamed')).toEqual({ name: 'Renamed' });
    expect(await getCommunity(db, 'main')).toEqual({ id: 'main', name: 'Renamed' });
    expect(await storedHash(db, 'main')).toBe(await sha256Hex(secret));
    expect(await renameCommunity(db, 'missing', 'x')).toEqual({ notFound: true });
});

test('renameCommunity cleans the name itself and rejects bad names', async () => {
    const db = env.DB;
    await createCommunity(db, 'main', 'Main');
    expect(await renameCommunity(db, 'main', '  Two   words ')).toEqual({ name: 'Two words' });
    for (const name of ['', '   ', 'x'.repeat(MAX_NAME_LENGTH + 1), undefined]) {
        expect((await renameCommunity(db, 'main', name)).error, String(name)).toEqual(expect.any(String));
    }
    expect((await getCommunity(db, 'main')).name).toBe('Two words');
});

test('rotateSecret replaces the secret', async () => {
    const db = env.DB;
    const created = await createCommunity(db, 'main', 'Main');
    const rotated = await rotateSecret(db, 'main');
    expect(rotated.secret).toMatch(/^[0-9a-f]{64}$/);
    expect(rotated.secret).not.toBe(created.secret);
    expect(await storedHash(db, 'main')).toBe(await sha256Hex(rotated.secret));
    expect(await rotateSecret(db, 'missing')).toBe(null);
});

test('deleteCommunity cascades to quotes, roles, and invites', async () => {
    const db = env.DB;
    await createCommunity(db, 'a', 'A');
    await createCommunity(db, 'b', 'B');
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
    await createCommunity(db, 'a', 'Alpha');
    await createCommunity(db, 'b', 'Beta');
    const user = await makeUser(db, 'twitch', '1', 'Night');
    await db.prepare("INSERT INTO community_roles VALUES ('b', ?, 'editor')").bind(user.id).run();

    const owner = { userId: user.id, isOwner: true, roles: new Map() };
    expect((await listCommunitiesFor(db, owner)).map((c) => c.id)).toEqual(['a', 'b']);
    const member = { userId: user.id, isOwner: false, roles: new Map([['b', 'editor']]) };
    expect((await listCommunitiesFor(db, member)).map((c) => c.id)).toEqual(['b']);
});

test('deleteCommunity deletes users who then have no owner flag and no role, and their unused invites', async () => {
    const db = env.DB;
    await createCommunity(db, 'a', 'A');
    await createCommunity(db, 'b', 'B');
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
