// Chat commands for quotes. These are thin wrappers over store.js.
import { parsePositiveInt } from '../../params.js';
import { addQuote, deleteQuote, getQuote, getRandomQuote, normaliseSearch, updateQuoteText } from './store.js';

// Display names come from Nightbot. Keep only the first 100 code points.
const MAX_AUTHOR_LENGTH = 100;

const quote = {
    modOnly: false,
    query: 'id=$(querystring)',
    usage: '!quote [number or text]',
    description: 'Shows a quote. With no text, it shows a random quote. With a number, such as 3 or #3, it shows that quote. '
        + 'With other text, or a number that has no quote, it shows a random quote that contains the text. '
        + 'The match ignores the case of A to Z. If nothing matches, it replies "No matching quote found." '
        + 'If there is no text and there are no quotes, it replies "No quotes yet."',
    examples: [
        { input: '!quote', reply: '#7: Kia ora everyone (added by Aroha)' },
        { input: '!quote 3', reply: '#3: Third time lucky (added by Tane)' },
        { input: '!quote cabbage', reply: '#12: The cabbage was huge (added by Aroha)' },
        { input: '!quote zzzz', reply: 'No matching quote found.' },
    ],
    async run({ db, community, params }) {
        const id = (params.get('id') ?? '').trim();

        let found;
        if (id === '') {
            found = await getRandomQuote(db, community.id);
            if (!found) {
                return 'No quotes yet.';
            }
        } else {
            // Try the text as a quote number first, then as a search.
            const num = parsePositiveInt(id);
            const search = normaliseSearch(id);
            if (num !== null) {
                found = await getQuote(db, community.id, num);
            }
            if (!found) {
                found = await getRandomQuote(db, community.id, search);
            }
            if (!found) {
                // Do not repeat the search text: a viewer could make the bot say anything.
                return 'No matching quote found.';
            }
        }

        const addedBy = found.addedBy ? ` (added by ${found.addedBy})` : '';
        return `#${found.num}: ${found.text}${addedBy}`;
    },
};

const addquote = {
    modOnly: true,
    query: 'text=$(querystring)',
    usage: '!addquote <quote>',
    description: 'Adds a quote. The bot replies with the number of the new quote.',
    examples: [
        { input: '!addquote Kia ora everyone', reply: 'Added quote #13.' },
        { input: '!addquote', reply: 'Usage: !addquote <quote>' },
    ],
    async run({ db, community, params, user }) {
        // The name comes from the Nightbot header, never from a query param.
        const name = user?.displayName || user?.name || null;
        const addedBy = name === null ? null : Array.from(name).slice(0, MAX_AUTHOR_LENGTH).join('');
        const result = await addQuote(db, community.id, params.get('text'), addedBy);
        if (!result.ok) {
            return result.code === 'empty' ? 'Usage: !addquote <quote>' : result.error;
        }
        return `Added quote #${result.num}.`;
    },
};

const editquote = {
    modOnly: true,
    query: 'text=$(querystring)',
    usage: '!editquote <number> <new quote>',
    description: 'Changes the text of a quote. Give the quote number first, then the new text. '
        + 'The number and the name of the person who added the quote stay the same.',
    examples: [
        { input: '!editquote 13 Kia ora koutou', reply: 'Edited quote #13.' },
        { input: '!editquote 99 Hello', reply: 'Quote #99 not found.' },
        { input: '!editquote 13', reply: 'Usage: !editquote <number> <new quote>' },
    ],
    async run({ db, community, params }) {
        // The first word is the number. The rest is the new text.
        const match = /^(\S+)\s+(\S[\s\S]*)$/.exec((params.get('text') ?? '').trim());
        const num = match ? parsePositiveInt(match[1]) : null;
        if (num === null) {
            return 'Usage: !editquote <number> <new quote>';
        }
        const result = await updateQuoteText(db, community.id, num, match[2]);
        if (!result.ok) {
            return result.code === 'not_found' ? `Quote #${num} not found.` : result.error;
        }
        return `Edited quote #${num}.`;
    },
};

const delquote = {
    modOnly: true,
    query: 'id=$(querystring)',
    usage: '!delquote <number>',
    description: 'Deletes the quote with that number. '
        + 'If you delete the highest-numbered quote, the next new quote reuses its number. Quote numbers are per community.',
    examples: [
        { input: '!delquote 13', reply: 'Deleted quote #13.' },
        { input: '!delquote 99', reply: 'Quote #99 not found.' },
    ],
    async run({ db, community, params }) {
        const num = parsePositiveInt((params.get('id') ?? '').trim());
        if (num === null) {
            return 'Usage: !delquote <number>';
        }
        const deleted = await deleteQuote(db, community.id, num);
        return deleted ? `Deleted quote #${num}.` : `Quote #${num} not found.`;
    },
};

export const commands = { quote, addquote, editquote, delquote };
