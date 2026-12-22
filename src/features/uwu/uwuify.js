// Turns text into "uwu speech". It does not read the database: the caller passes the settings
// (the shape is described at getUwuSettings() in store.js) and, for tests, a `random` function.
import { LinkifyIt } from 'linkify-it';

const LINK_TOKEN = '[link]';
const FIXED_UWU_FACES = ['UwU', 'OwO'];
const TRAILING_PUNCTUATION = /(,|[.?!]+)$/;
// Command prefixes at the start of a text. Invisible characters count too, so that they cannot hide a prefix.
const LEADING_PREFIX = /^[!/.~\s\p{Cc}\p{Default_Ignorable_Code_Point}]+/u;
// The link token, a run of letters, or a run of numbers.
const WORD_PARTS = /\[link\]|\p{L}+|\p{N}+/gu;
const linkify = new LinkifyIt({ fuzzyLink: true });

// Replaces each link in the text with the link token.
function hideLinks(text) {
    const matches = linkify.match(text);
    if (!matches) {
        return text;
    }
    let result = '';
    let position = 0;
    for (const match of matches) {
        result += text.slice(position, match.index) + LINK_TOKEN;
        position = match.lastIndex;
    }
    return result + text.slice(position);
}

// Returns a whole number from min to max, both included.
function randomBetween(random, min, max) {
    return min + Math.floor(random() * (max - min + 1));
}

function pick(random, list) {
    return list[Math.floor(random() * list.length)];
}

// Rolls for something to add: a face, else an action, else UwU or OwO, else nothing.
// Each roll happens only if the earlier ones failed. A chance of 0 never succeeds.
function rollAddOn(settings, random) {
    if (random() < settings.faceChance / 100 && settings.faces.length > 0) {
        return pick(random, settings.faces);
    }
    if (random() < settings.actionChance / 100 && settings.actions.length > 0) {
        return `*${pick(random, settings.actions)}*`;
    }
    if (random() < settings.uwuChance / 100) {
        return pick(random, FIXED_UWU_FACES);
    }
    return '';
}

// The letter rules: r and l become w, "na" becomes "nya", and "tt" before a letter becomes "dd".
function changeLetters(core) {
    return core
        .replace(/[rl]/g, 'w')
        .replace(/n([aeiou])/g, 'ny$1')
        .replace(/([aeiou])tt([^t])/g, '$1dd$2');
}

// Keeps the text, replaces it, or returns null when neither list has it.
function lookUp(text, settings, keepWords) {
    if (text === LINK_TOKEN || keepWords.has(text)) {
        return text;
    }
    return settings.replacements.get(text) ?? null;
}

function joinParts(parts) {
    return parts.filter((part) => part !== '').join(' ');
}

function uwuifyWord(word, settings, keepWords, random) {
    // Step 1: split off the trailing punctuation.
    const punctuationMatch = TRAILING_PUNCTUATION.exec(word);
    const core = punctuationMatch ? word.slice(0, punctuationMatch.index) : word;
    const punctuation = punctuationMatch ? punctuationMatch[0] : '';

    // Step 2: look up the whole word, then each part of it. So "(long)" and "long-term" keep "long".
    // Change the letters of the parts that are in neither list.
    let result = lookUp(core, settings, keepWords)
        ?? core.replace(WORD_PARTS, (part) => lookUp(part, settings, keepWords) ?? changeLetters(part));

    // Step 3: repeat the punctuation, and maybe add a face or action after it.
    if (punctuation === '' || !/[\p{L}\p{N}]$/u.test(core)) {
        return result + punctuation;
    }
    if (punctuation === ',') {
        result += ',';
    } else {
        result += punctuation.repeat(randomBetween(random, settings.minPunctuation, settings.maxPunctuation));
    }
    return joinParts([result, rollAddOn(settings, random)]);
}

export function uwuify(text, settings, random = Math.random) {
    const keepWords = new Set(settings.keepWords);
    // Remove the prefix before the link check, because the check misses a link that follows "/" or ".".
    const input = String(text).replace(LEADING_PREFIX, '');
    const words = hideLinks(input).toLowerCase().trim().split(/\s+/).filter((word) => word !== '');
    const joined = words.map((word) => uwuifyWord(word, settings, keepWords, random)).join(' ');

    // Remove a leading command prefix. Another bot in the channel could run the reply as a command.
    // Do it again here, because a replacement can start with a prefix.
    const result = joined.replace(LEADING_PREFIX, '');
    if (result === '') {
        return '';
    }
    return joinParts([result, rollAddOn(settings, random)]);
}
