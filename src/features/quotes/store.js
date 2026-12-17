// All quote SQL and rules. Chat and the portal both use this file.
// Every function takes the community ID and scopes its queries by it.

export const MAX_TEXT_LENGTH = 300;
export const PAGE_SIZE = 50;

const OPENING_MARKS = ['"', '\u201c'];
const CLOSING_MARKS = ['"', '\u201d'];

// Tells users how quotes are formatted. The Usage page and the portal quote forms show it.
// The examples use the current year. Keep it in step with formatQuote().
export function formatRule() {
    const year = nzYear(new Date());
    return 'A quote that does not start with a quotation mark is saved in quotation marks, with the year added. '
        + `For example, Kia ora is saved as "Kia ora" - ${year}. `
        + 'A quote that is fully in quotation marks gets the year added. '
        + `Any other quote is saved as typed, such as "Kia ora" - Aroha, ${year}.`;
}

// Returns the year of the date in New Zealand time.
function nzYear(date) {
    return new Intl.DateTimeFormat('en-NZ', { timeZone: 'Pacific/Auckland', year: 'numeric' }).format(date);
}

// Puts the quote in quotation marks and adds the year, unless the text already has them.
// Expects text that has been trimmed and is not empty.
function formatQuote(text) {
    const year = nzYear(new Date());
    if (!OPENING_MARKS.includes(text[0])) {
        return `"${text}" - ${year}`;
    }
    // A single mark has no closing mark, so it is left as typed.
    if (text.length > 1 && CLOSING_MARKS.includes(text[text.length - 1])) {
        return `${text} - ${year}`;
    }
    return text;
}

// Collapse whitespace, format the quote, and check the length of the result.
// Returns { ok: true, text } or { ok: false, code: 'empty' | 'too_long', error }.
export function cleanText(raw) {
    const collapsed = String(raw ?? '').replace(/\s+/g, ' ').trim();
    if (collapsed === '') {
        return { ok: false, code: 'empty', error: 'The quote cannot be empty.' };
    }
    const text = formatQuote(collapsed);
    if (Array.from(text).length > MAX_TEXT_LENGTH) {
        return { ok: false, code: 'too_long', error: `That quote is too long (max ${MAX_TEXT_LENGTH} characters, including any quotation marks and year that are added).` };
    }
    return { ok: true, text };
}

// Returns { ok: true, num } or { ok: false, code, error }.
export async function addQuote(db, communityId, rawText, addedBy) {
    const cleaned = cleanText(rawText);
    if (!cleaned.ok) {
        return cleaned;
    }
    // One statement picks the next number, so two adds cannot get the same one.
    // If the highest-numbered quote was deleted, its number is used again.
    const num = await db
        .prepare(
            'INSERT INTO quotes (community_id, num, text, added_by) ' +
            'SELECT ?, COALESCE(MAX(num), 0) + 1, ?, ? FROM quotes WHERE community_id = ? ' +
            'RETURNING num'
        )
        .bind(communityId, cleaned.text, addedBy, communityId)
        .first('num');
    return { ok: true, num };
}

// Returns { num, text, addedBy, createdAt } or null.
export async function getQuote(db, communityId, num) {
    const row = await db
        .prepare('SELECT num, text, added_by, created_at FROM quotes WHERE community_id = ? AND num = ?')
        .bind(communityId, num)
        .first();
    return toQuote(row);
}

// Returns a random quote, or null. With `search`, picks only from quotes whose text contains it.
export async function getRandomQuote(db, communityId, search = '') {
    const filter = searchFilter(search);
    const row = await db
        .prepare(
            'SELECT num, text, added_by, created_at FROM quotes ' +
            `WHERE community_id = ? ${filter.sql}ORDER BY RANDOM() LIMIT 1`
        )
        .bind(communityId, ...filter.values)
        .first();
    return toQuote(row);
}

// Returns { quotes, page, hasPrevious, hasNext }. `search` works as in searchFilter().
export async function listQuotes(db, communityId, { search = '', page = 1 } = {}) {
    const pageNumber = Number.isSafeInteger(page) && page > 0 ? page : 1;
    const filter = searchFilter(search);
    const values = [communityId, ...filter.values];
    // One extra row tells us whether there is a next page.
    values.push(PAGE_SIZE + 1, (pageNumber - 1) * PAGE_SIZE);
    const { results } = await db
        .prepare(
            'SELECT num, text, added_by, created_at FROM quotes ' +
            `WHERE community_id = ? ${filter.sql}ORDER BY num LIMIT ? OFFSET ?`
        )
        .bind(...values)
        .all();
    return {
        quotes: results.slice(0, PAGE_SIZE).map(toQuote),
        page: pageNumber,
        hasPrevious: pageNumber > 1,
        hasNext: results.length > PAGE_SIZE,
    };
}

// Returns { ok: true }, or { ok: false, code, error } (code 'not_found' if there is no such quote).
export async function updateQuoteText(db, communityId, num, rawText) {
    const cleaned = cleanText(rawText);
    if (!cleaned.ok) {
        return cleaned;
    }
    const result = await db
        .prepare('UPDATE quotes SET text = ? WHERE community_id = ? AND num = ?')
        .bind(cleaned.text, communityId, num)
        .run();
    if (result.meta.changes !== 1) {
        return { ok: false, code: 'not_found', error: 'That quote does not exist.' };
    }
    return { ok: true };
}

// Returns true if a quote was deleted.
export async function deleteQuote(db, communityId, num) {
    const result = await db
        .prepare('DELETE FROM quotes WHERE community_id = ? AND num = ?')
        .bind(communityId, num)
        .run();
    return result.meta.changes > 0;
}

// Collapses whitespace in search text. cleanText() does the same to stored quotes, so searches can match them.
export function normaliseSearch(search) {
    return String(search).replace(/\s+/g, ' ').trim();
}

// The SQL filter for a case-insensitive substring search. An empty search matches all quotes.
// Case folding covers ASCII letters only, because SQLite lower() does only that.
// instr() matches every character literally, so no escaping is needed.
// Do not use LIKE here: D1 limits a LIKE pattern to 50 bytes, and searches come from chat.
function searchFilter(rawSearch) {
    const search = normaliseSearch(rawSearch);
    if (search === '') {
        return { sql: '', values: [] };
    }
    return { sql: 'AND instr(lower(text), lower(?)) > 0 ', values: [search] };
}

function toQuote(row) {
    return row ? { num: row.num, text: row.text, addedBy: row.added_by, createdAt: row.created_at } : null;
}
