// All UwU SQL and rules. Chat and the portal use this file.
// The database holds the default settings, in the column defaults of uwu_settings.
// The first read of a community adds its row. Resetting deletes the row.
import { parseWholeNumber } from '../../params.js';
import { normaliseText } from '../../shared/normalise-text.js';

export const MAX_LIST_LINES = 100;
export const MAX_LINE_LENGTH = 100;

// The number fields, with the allowed range of each. The portal uses this too.
export const NUMBER_FIELDS = {
    faceChance: { min: 0, max: 100 },
    actionChance: { min: 0, max: 100 },
    uwuChance: { min: 0, max: 100 },
    minPunctuation: { min: 1, max: 10 },
    maxPunctuation: { min: 1, max: 10 },
};

const nonEmptyLines = (text) => text.split('\n').map((line) => line.trim()).filter((line) => line !== '');

// Splits "word=replacement" at the first "=". Both parts are '' if there is no "=".
function splitReplacement(line) {
    const position = line.indexOf('=');
    if (position < 0) {
        return { word: '', replacement: '' };
    }
    return { word: line.slice(0, position).trim(), replacement: line.slice(position + 1).trim() };
}

function parseReplacements(text) {
    const replacements = new Map();
    for (const line of nonEmptyLines(text)) {
        const { word, replacement } = splitReplacement(line);
        if (word !== '' && replacement !== '') {
            replacements.set(word.toLowerCase(), replacement);
        }
    }
    return replacements;
}

// Returns the settings of the community. If the community has no row yet, this adds it with the defaults.
// Returns { faceChance, actionChance, uwuChance, minPunctuation, maxPunctuation,
//   faces, actions, keepWords (lists of text), replacements (Map of word to replacement),
//   text: { faces, actions, replacements, keepWords } (the stored text, for the form) }.
export async function getUwuSettings(db, communityId) {
    const [, selected] = await db.batch([
        db.prepare('INSERT INTO uwu_settings (community_id) VALUES (?) ON CONFLICT (community_id) DO NOTHING').bind(communityId),
        db.prepare(
            'SELECT face_chance, action_chance, uwu_chance, min_punctuation, max_punctuation, ' +
            'faces, actions, replacements, keep_words FROM uwu_settings WHERE community_id = ?'
        ).bind(communityId),
    ]);
    const row = selected.results[0];
    return {
        faceChance: row.face_chance,
        actionChance: row.action_chance,
        uwuChance: row.uwu_chance,
        minPunctuation: row.min_punctuation,
        maxPunctuation: row.max_punctuation,
        faces: nonEmptyLines(row.faces),
        actions: nonEmptyLines(row.actions),
        keepWords: nonEmptyLines(row.keep_words).map((word) => word.toLowerCase()),
        replacements: parseReplacements(row.replacements),
        text: { faces: row.faces, actions: row.actions, replacements: row.replacements, keepWords: row.keep_words },
    };
}

// Cleans a list. Returns { lines } or { error }.
// `checkLine(line)` returns an error text or null. `lines` are the cleaned lines.
function cleanList(value, checkLine) {
    const lines = [];
    for (const rawLine of String(value ?? '').split('\n')) {
        const line = normaliseText(rawLine);
        if (line === '') {
            continue;
        }
        if (Array.from(line).length > MAX_LINE_LENGTH) {
            return { error: `Each line must be at most ${MAX_LINE_LENGTH} characters.` };
        }
        const lineError = checkLine(line);
        if (lineError) {
            return { error: lineError };
        }
        lines.push(line);
    }
    if (lines.length > MAX_LIST_LINES) {
        return { error: `Use at most ${MAX_LIST_LINES} lines.` };
    }
    return { lines };
}

function checkReplacement(line) {
    const { word, replacement } = splitReplacement(line);
    if (word === '' || replacement === '' || /\s/.test(word)) {
        return 'Write each line as word=replacement, with one word before the "=" and a replacement after it.';
    }
    return null;
}

function checkKeepWord(line) {
    return /\s/.test(line) ? 'Write one word on each line.' : null;
}

const LIST_CHECKS = {
    faces: () => null,
    actions: () => null,
    replacements: checkReplacement,
    keepWords: checkKeepWord,
};

// Saves all settings in one write. `typed` holds the text of each field:
// the five number fields, and faces, actions, replacements, and keepWords.
// Returns { ok: true }, or { errors } (an object of field name to message). Errors write nothing.
export async function saveUwuSettings(db, communityId, typed) {
    const errors = {};
    const numbers = {};

    for (const [field, { min, max }] of Object.entries(NUMBER_FIELDS)) {
        const number = parseWholeNumber(typed[field]);
        if (number !== null && number >= min && number <= max) {
            numbers[field] = number;
        } else {
            errors[field] = `Use a whole number from ${min} to ${max}.`;
        }
    }
    if (numbers.minPunctuation !== undefined && numbers.maxPunctuation !== undefined
        && numbers.minPunctuation > numbers.maxPunctuation) {
        errors.maxPunctuation = 'Use a number that is at least the fewest repeated punctuation marks.';
    }
    const lists = {};
    for (const field of Object.keys(LIST_CHECKS)) {
        const cleaned = cleanList(typed[field], LIST_CHECKS[field]);
        if (cleaned.error) {
            errors[field] = cleaned.error;
        } else {
            lists[field] = cleaned.lines.join('\n');
        }
    }
    if (Object.keys(errors).length > 0) {
        return { errors };
    }

    await db
        .prepare(
            'INSERT INTO uwu_settings (community_id, face_chance, action_chance, uwu_chance, min_punctuation, ' +
            'max_punctuation, faces, actions, replacements, keep_words) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ' +
            'ON CONFLICT (community_id) DO UPDATE SET face_chance = excluded.face_chance, ' +
            'action_chance = excluded.action_chance, uwu_chance = excluded.uwu_chance, ' +
            'min_punctuation = excluded.min_punctuation, max_punctuation = excluded.max_punctuation, ' +
            'faces = excluded.faces, actions = excluded.actions, replacements = excluded.replacements, ' +
            'keep_words = excluded.keep_words'
        )
        .bind(
            communityId,
            numbers.faceChance, numbers.actionChance, numbers.uwuChance, numbers.minPunctuation, numbers.maxPunctuation,
            lists.faces, lists.actions, lists.replacements, lists.keepWords
        )
        .run();
    return { ok: true };
}

// Deletes the community's row. The next read adds it again with the defaults.
export async function resetUwuSettings(db, communityId) {
    await db.prepare('DELETE FROM uwu_settings WHERE community_id = ?').bind(communityId).run();
}
