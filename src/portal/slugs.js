// One definition of a slug. Community IDs and feature IDs both use it, and so do the router
// patterns and the HTML pattern on the create form.
// The "-" has a backslash. Browsers use the "v" flag for pattern="...", and with that flag a
// bare "-" is not allowed at the end of a character class.
export const SLUG_MAX_LENGTH = 32;
export const SLUG_SOURCE = `[a-z0-9\\-]{1,${SLUG_MAX_LENGTH}}`;
export const SLUG_PATTERN = new RegExp(`^${SLUG_SOURCE}$`);

// Names under /c/<community>/ that the portal uses itself. A feature cannot use them as an ID.
export const RESERVED_COMMUNITY_PATHS = ['people', 'features', 'secret'];
