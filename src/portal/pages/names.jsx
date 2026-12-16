// How people are shown in the portal. One person (user) can have several logins, so a person
// is a list of logins. Pages call personNames() everywhere a person appears.
import { randomHex } from '../../crypto.js';
import { providerLabel } from '../auth/providers.js';

// Groups query rows by user. Each row needs user_id, provider, provider_user_id, and display_name.
// `extra(row)` returns other fields to copy from the first row of each user.
// Returns [{ userId, ...extra, logins: [{ provider, providerUserId, displayName }] }], sorted by name.
export function groupByUser(rows, extra = () => ({})) {
    const people = new Map();
    for (const row of rows) {
        if (!people.has(row.user_id)) {
            people.set(row.user_id, { userId: row.user_id, ...extra(row), logins: [] });
        }
        people.get(row.user_id).logins.push({
            provider: row.provider,
            providerUserId: row.provider_user_id,
            displayName: row.display_name,
        });
    }
    return [...people.values()].sort(compareByName);
}

function compareByName(a, b) {
    const nameA = (a.logins[0]?.displayName ?? '').toLowerCase();
    const nameB = (b.logins[0]?.displayName ?? '').toLowerCase();
    if (nameA !== nameB) {
        return nameA < nameB ? -1 : 1;
    }
    return a.userId - b.userId;
}

// The names of a person as plain text, for screen reader text. Same names are listed once.
export function plainNames(logins) {
    return [...new Set(logins.map((login) => login.displayName))].join(' and ');
}

// One chip for each distinct name. Logins with the same name share one chip, and its tooltip
// lists all of them. The mark is for sighted users. Screen readers read the tooltip as the
// description of the chip. src/client/tooltip.js shows and hides the tooltip.
// The chip is a button so that touch users have something to tap to open the details.
// Each tooltip ID has a random part, because a page can show the same person twice. A counter
// would give different HTML for the same data, and would show how busy the Worker is.
export function personNames(logins) {
    const byName = new Map();
    for (const login of logins) {
        if (!byName.has(login.displayName)) {
            byName.set(login.displayName, []);
        }
        byName.get(login.displayName).push(login);
    }

    const chips = [];
    for (const [name, group] of byName) {
        const tip = group.map((login) => `${providerLabel(login.provider)} · ${login.provider}:${login.providerUserId}`).join('\n');
        const marks = group.map((login) => providerLabel(login.provider).charAt(0)).join('');
        const tipId = `chip-tip-${randomHex(4)}`;
        if (chips.length > 0) {
            chips.push(' ');
        }
        chips.push(
            <span class="chip-wrap">
                <button type="button" class="chip" aria-describedby={tipId}>
                    <span class="chip-mark" aria-hidden="true">{marks}</span>
                    <span class="chip-name">{name}</span>
                </button>
                <span role="tooltip" id={tipId} class="chip-tip" popover="manual">{tip}</span>
            </span>
        );
    }
    return <>{chips}</>;
}
