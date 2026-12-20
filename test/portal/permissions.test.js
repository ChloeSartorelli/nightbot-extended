import { expect, test } from 'vitest';
import { can } from '../../src/portal/permissions.js';

function access(kind, roles = {}) {
    return { userId: 1, isOwner: kind === 'owner', roles: new Map(Object.entries(roles)) };
}

const owner = access('owner');
const adminOfA = access('user', { a: 'admin' });
const editorOfA = access('user', { a: 'editor' });
const adminAEditorB = access('user', { a: 'admin', b: 'editor' });
const nobody = access('user');

const cases = [
    // [who, label, action, target, expected]
    [owner, 'owner', 'manageCommunities', {}, true],
    [adminOfA, 'admin', 'manageCommunities', {}, false],
    [editorOfA, 'editor', 'manageCommunities', {}, false],
    [nobody, 'nobody', 'manageCommunities', {}, false],

    [owner, 'owner', 'manageUsers', {}, true],
    [adminOfA, 'admin', 'manageUsers', {}, false],
    [editorOfA, 'editor', 'manageUsers', {}, false],
    [nobody, 'nobody', 'manageUsers', {}, false],

    [owner, 'owner', 'manageOwners', {}, true],
    [adminOfA, 'admin', 'manageOwners', {}, false],
    [editorOfA, 'editor', 'manageOwners', {}, false],

    [owner, 'owner', 'editCommunity', { communityId: 'a' }, true],
    [owner, 'owner', 'editCommunity', { communityId: 'anything' }, true],
    [adminOfA, 'admin of a', 'editCommunity', { communityId: 'a' }, true],
    [adminOfA, 'admin of a', 'editCommunity', { communityId: 'b' }, false],
    [editorOfA, 'editor of a', 'editCommunity', { communityId: 'a' }, true],
    [editorOfA, 'editor of a', 'editCommunity', { communityId: 'b' }, false],
    [nobody, 'nobody', 'editCommunity', { communityId: 'a' }, false],

    [owner, 'owner', 'manageFeatures', { communityId: 'a' }, true],
    [owner, 'owner', 'manageFeatures', { communityId: 'anything' }, true],
    [adminOfA, 'admin of a', 'manageFeatures', { communityId: 'a' }, true],
    [adminOfA, 'admin of a', 'manageFeatures', { communityId: 'b' }, false],
    [editorOfA, 'editor of a', 'manageFeatures', { communityId: 'a' }, false],
    [nobody, 'nobody', 'manageFeatures', { communityId: 'a' }, false],

    [owner, 'owner', 'rotateSecret', { communityId: 'a' }, true],
    [adminOfA, 'admin of a', 'rotateSecret', { communityId: 'a' }, true],
    [adminOfA, 'admin of a', 'rotateSecret', { communityId: 'b' }, false],
    [editorOfA, 'editor of a', 'rotateSecret', { communityId: 'a' }, false],
    [nobody, 'nobody', 'rotateSecret', { communityId: 'a' }, false],

    [owner, 'owner', 'viewPeople', { communityId: 'a' }, true],
    [adminOfA, 'admin of a', 'viewPeople', { communityId: 'a' }, true],
    [adminOfA, 'admin of a', 'viewPeople', { communityId: 'b' }, false],
    [editorOfA, 'editor of a', 'viewPeople', { communityId: 'a' }, false],
    [nobody, 'nobody', 'viewPeople', { communityId: 'a' }, false],

    [owner, 'owner', 'setTwitchChannel', { communityId: 'a' }, true],
    [adminOfA, 'admin of a', 'setTwitchChannel', { communityId: 'a' }, false],
    [editorOfA, 'editor of a', 'setTwitchChannel', { communityId: 'a' }, false],
    [nobody, 'nobody', 'setTwitchChannel', { communityId: 'a' }, false],

    [owner, 'owner', 'makeEncryptionKey', undefined, true],
    [adminOfA, 'admin of a', 'makeEncryptionKey', undefined, false],
    [editorOfA, 'editor of a', 'makeEncryptionKey', undefined, false],
    [nobody, 'nobody', 'makeEncryptionKey', undefined, false],

    [owner, 'owner', 'invite', { role: 'owner', communityId: null }, true],
    [owner, 'owner', 'invite', { role: 'admin', communityId: 'a' }, true],
    [owner, 'owner', 'invite', { role: 'editor', communityId: 'a' }, true],
    [owner, 'owner', 'invite', { role: 'owner', communityId: 'a' }, false],
    [owner, 'owner', 'invite', { role: 'admin', communityId: null }, false],
    [owner, 'owner', 'invite', { role: 'editor', communityId: null }, false],
    [owner, 'owner', 'invite', { role: 'superuser', communityId: 'a' }, false],
    [adminOfA, 'admin of a', 'invite', { role: 'editor', communityId: 'a' }, true],
    [adminOfA, 'admin of a', 'invite', { role: 'admin', communityId: 'a' }, false],
    [adminOfA, 'admin of a', 'invite', { role: 'owner', communityId: null }, false],
    [adminOfA, 'admin of a', 'invite', { role: 'editor', communityId: 'b' }, false],
    [adminOfA, 'admin of a', 'invite', { role: 'editor', communityId: null }, false],
    [adminAEditorB, 'admin of a, editor of b', 'invite', { role: 'editor', communityId: 'b' }, false],
    [editorOfA, 'editor of a', 'invite', { role: 'editor', communityId: 'a' }, false],
    [nobody, 'nobody', 'invite', { role: 'editor', communityId: 'a' }, false],

    [owner, 'owner', 'removeMember', { communityId: 'a', targetRole: 'admin' }, true],
    [owner, 'owner', 'removeMember', { communityId: 'a', targetRole: 'editor' }, true],
    [adminOfA, 'admin of a', 'removeMember', { communityId: 'a', targetRole: 'editor' }, true],
    [adminOfA, 'admin of a', 'removeMember', { communityId: 'a', targetRole: 'admin' }, false],
    [adminOfA, 'admin of a', 'removeMember', { communityId: 'b', targetRole: 'editor' }, false],
    [adminOfA, 'admin of a', 'removeMember', { communityId: 'a', targetRole: 'owner' }, false],
    [editorOfA, 'editor of a', 'removeMember', { communityId: 'a', targetRole: 'editor' }, false],
    [nobody, 'nobody', 'removeMember', { communityId: 'a', targetRole: 'editor' }, false],
];

for (const [who, label, action, target, expected] of cases) {
    test(`${label} ${expected ? 'can' : 'cannot'} ${action} ${JSON.stringify(target)}`, () => {
        expect(can(who, action, target)).toBe(expected);
    });
}

test('an unknown action throws instead of allowing it', () => {
    expect(() => can(owner, 'nope')).toThrow(/Unknown permission/);
    expect(() => can(owner, '__proto__')).toThrow(/Unknown permission/);
    expect(() => can(owner, 'toString')).toThrow(/Unknown permission/);
});

test('a missing target never grants access', () => {
    expect(can(adminOfA, 'invite', { communityId: 'a' })).toBe(false);
    expect(can(adminOfA, 'editCommunity', { communityId: undefined })).toBe(false);
    expect(can(adminOfA, 'manageFeatures', { communityId: undefined })).toBe(false);
});
