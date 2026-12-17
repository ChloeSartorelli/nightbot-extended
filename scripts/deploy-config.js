// The logic of scripts/write-deploy-config.js, kept apart so that the tests can import it.

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LABEL_PATTERN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
const MAX_HOST_LENGTH = 253;
const MAX_LABEL_LENGTH = 63;

// Each placeholder is matched with its quotes. The count is how often it must occur in the template.
export const PLACEHOLDERS = [
    { text: '"REPLACE_WITH_YOUR_DATABASE_ID"', variable: 'D1_DATABASE_ID', count: 1 },
    { text: '"admin.example.com"', variable: 'ADMIN_HOST', count: 2 },
    { text: '"bot.example.com"', variable: 'BOT_HOST', count: 2 },
];

// A plain lower-case hostname: two or more labels, no port or trailing dot, and no all-numeric last label (an IP).
function isValidHost(host) {
    if (host.length > MAX_HOST_LENGTH) {
        return false;
    }
    const labels = host.split('.');
    if (labels.length < 2 || /^[0-9]+$/.test(labels.at(-1))) {
        return false;
    }
    return labels.every((label) => label.length <= MAX_LABEL_LENGTH && LABEL_PATTERN.test(label));
}

function escapeRegExp(text) {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Returns the template text with the values from `env` in place of the placeholders.
// Throws an Error that names the variable at fault. The message never holds a value.
export function buildDeployConfig(template, env) {
    const values = {};
    for (const { variable } of PLACEHOLDERS) {
        const value = env[variable];
        if (typeof value !== 'string' || value === '') {
            throw new Error(`${variable} is not set.`);
        }
        values[variable] = value;
    }
    if (!UUID_PATTERN.test(values.D1_DATABASE_ID)) {
        throw new Error('D1_DATABASE_ID must be a database ID, like 00000000-0000-0000-0000-000000000000.');
    }
    for (const variable of ['ADMIN_HOST', 'BOT_HOST']) {
        if (!isValidHost(values[variable])) {
            throw new Error(`${variable} must be a lower-case hostname, like bot.yourdomain.com. Do not add a scheme, port, or path.`);
        }
    }
    if (values.ADMIN_HOST === values.BOT_HOST) {
        throw new Error('ADMIN_HOST and BOT_HOST must be different hostnames.');
    }

    // Check the template first, so that a changed template fails instead of deploying a placeholder.
    for (const { text, count } of PLACEHOLDERS) {
        if (template.split(text).length - 1 !== count) {
            throw new Error(`wrangler.jsonc must contain ${text} exactly ${count} time(s). Update scripts/deploy-config.js to match.`);
        }
    }

    // Replace in one pass, so that a value can never be replaced again.
    const replacements = new Map(PLACEHOLDERS.map(({ text, variable }) => [text, JSON.stringify(values[variable])]));
    const alternatives = PLACEHOLDERS.map(({ text }) => escapeRegExp(text));
    const pattern = new RegExp(alternatives.join('|'), 'g');
    return template.replace(pattern, (match) => replacements.get(match));
}
