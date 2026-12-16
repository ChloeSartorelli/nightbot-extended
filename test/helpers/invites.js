// Returns the invite link token found in a page.
export function tokenFromPage(body) {
    const match = /\/invite\/([A-Za-z0-9_-]{43})/.exec(body);
    return match ? match[1] : null;
}

async function sha256(text) {
    return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))).toHex();
}

// Adds an unused invite with plain SQL. Returns { token, hash }.
export async function insertInvite(db, { role, communityId, createdBy }) {
    const token = crypto.getRandomValues(new Uint8Array(32)).toBase64({ alphabet: 'base64url', omitPadding: true });
    const hash = await sha256(token);
    await db
        .prepare(
            'INSERT INTO invites (token_hash, role, community_id, created_by, expires_at) ' +
            "VALUES (?, ?, ?, ?, datetime('now', '+7 days'))"
        )
        .bind(hash, role, communityId, createdBy)
        .run();
    return { token, hash };
}

// Returns 'unused', 'used', or null when there is no such invite.
export async function inviteState(db, hash) {
    const row = await db.prepare('SELECT used_at FROM invites WHERE token_hash = ?').bind(hash).first();
    if (row === null) {
        return null;
    }
    return row.used_at === null ? 'unused' : 'used';
}
