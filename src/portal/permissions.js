// The permission rules are defined here, in RULES. They decide access to communities, people,
// owners, users, the clips account, and feature settings. A user's own account and accepting an invite do not use them.
// - A route uses requirePermission() when the rule does not depend on form data. Other
//   handlers call can() before they read or change anything.
// - The portal checks `editCommunity` before it runs any route under /c/:community, including
//   the pages of a feature.
// - Some list and navigation code reads `access` directly, to decide what to show.
// Never trust a community id, user id, or role from a form without a check.
//
// `access` comes from loadAccess() in store/users.js: { userId, isOwner, roles: Map }.

import { forbiddenPage } from './pages/layout.jsx';

const COMMUNITY_ROLES = ['admin', 'editor'];

const RULES = {
    // Create, rename, and delete communities.
    manageCommunities: (access) => access.isOwner,

    // Rotate a community's secret. { communityId }
    rotateSecret: (access, { communityId }) => access.isOwner || isAdminOf(access, communityId),

    // Turn a community's features on or off. { communityId }
    manageFeatures: (access, { communityId }) => access.isOwner || isAdminOf(access, communityId),

    // Invite and remove owners.
    manageOwners: (access) => access.isOwner,

    // See and delete users.
    manageUsers: (access) => access.isOwner,

    // See and edit a community's data. { communityId }
    editCommunity: (access, { communityId }) => access.isOwner || access.roles.has(communityId),

    // Set the Twitch channel of a community.
    setTwitchChannel: (access) => access.isOwner,

    // Connect and remove the site's Twitch account for clips. Also shows the button that makes a TOKEN_ENCRYPTION_KEY.
    manageClipAccount: (access) => access.isOwner,

    // See a community's people and pending invites. { communityId }
    viewPeople: (access, { communityId }) => access.isOwner || access.roles.get(communityId) === 'admin',

    // Create or revoke an invite. { role, communityId }. Owner invites have no community.
    invite: (access, { role, communityId }) => {
        if (!access.isOwner && !isAdminOf(access, communityId)) {
            return false;
        }
        if (role === 'owner') {
            return access.isOwner && communityId === null;
        }
        if (role === 'admin') {
            return access.isOwner && isCommunityId(communityId);
        }
        return role === 'editor' && isCommunityId(communityId);
    },

    // Remove an admin or editor from a community. { communityId, targetRole }
    removeMember: (access, { communityId, targetRole }) => {
        if (!COMMUNITY_ROLES.includes(targetRole) || !isCommunityId(communityId)) {
            return false;
        }
        return access.isOwner || (isAdminOf(access, communityId) && targetRole === 'editor');
    },
};

// Route middleware. `target(c)` returns the target of the rule, when the rule needs one.
// The user must be signed in already (see requireUser in index.js).
export function requirePermission(action, target = () => ({})) {
    return async (c, next) => {
        if (!can(c.get('access'), action, target(c))) {
            return forbiddenPage(c);
        }
        await next();
    };
}

export function can(access, action, target = {}) {
    if (!Object.hasOwn(RULES, action)) {
        throw new Error(`Unknown permission "${action}".`);
    }
    return RULES[action](access, target) === true;
}

function isAdminOf(access, communityId) {
    return isCommunityId(communityId) && access.roles.get(communityId) === 'admin';
}

function isCommunityId(value) {
    return typeof value === 'string' && value !== '';
}
